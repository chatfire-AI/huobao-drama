import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'huobao-relay-'))
process.env.SQLITE_PATH = path.join(root, 'relay.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'
delete process.env.PUBLIC_BASE_URL

await import('../src/db/index.ts')
const {
  buildS3ObjectUrl,
  getRedactedMediaRelayConfig,
  probeMediaRelayConnection,
  saveMediaRelayConfig,
  uploadLocalMediaToRelay,
} = await import('../src/services/media-relay.ts')
const { prepareReferenceAudio, resolveReferenceAudioUrls } = await import('../src/services/reference-audio.ts')

const objects = new Map<string, { body: Buffer; authHeader: string }>()
let putCount = 0

const s3Mock = http.createServer(async (req, res) => {
  const u = new URL(req.url || '/', 'http://127.0.0.1')
  if (req.method === 'PUT') {
    putCount++
    const chunks: Buffer[] = []
    for await (const c of req) chunks.push(c as Buffer)
    objects.set(u.pathname, {
      body: Buffer.concat(chunks),
      authHeader: String(req.headers.authorization || ''),
    })
    res.writeHead(200).end()
    return
  }
  if (req.method === 'GET') {
    const found = objects.get(u.pathname)
    if (!found || !u.searchParams.get('X-Amz-Signature')) {
      res.writeHead(403).end('Forbidden')
      return
    }
    res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(found.body)
    return
  }
  res.writeHead(405).end()
})

await new Promise<void>(r => s3Mock.listen(0, '127.0.0.1', r))
const s3Endpoint = `http://127.0.0.1:${(s3Mock.address() as any).port}`

test('buildS3ObjectUrl uses virtual-hosted style for OSS/COS and path-style for R2/MinIO', () => {
  const ossUrl = buildS3ObjectUrl({
    enabled: true,
    endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    region: 'cn-hangzhou',
    bucket: 'my-drama',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
    publicBaseUrl: '',
  }, 'huobao-relay/abc.mp4')
  assert.equal(ossUrl.toString(), 'https://my-drama.oss-cn-hangzhou.aliyuncs.com/huobao-relay/abc.mp4')

  const r2Url = buildS3ObjectUrl({
    enabled: true,
    endpoint: 'https://acc123.r2.cloudflarestorage.com',
    region: 'auto',
    bucket: 'my-drama',
    accessKeyId: 'ak',
    secretAccessKey: 'sk',
    publicBaseUrl: '',
  }, 'huobao-relay/abc.mp4')
  assert.equal(r2Url.toString(), 'https://acc123.r2.cloudflarestorage.com/my-drama/huobao-relay/abc.mp4')
})

test('S3 SigV4 relay config redacts secret, passes probe, deduplicates uploads, and unlocks Aliyun Wan local audio', async () => {
  const saved = saveMediaRelayConfig({
    enabled: true,
    endpoint: s3Endpoint,
    region: 'auto',
    bucket: 'test-bucket',
    access_key_id: 'AKIA_TEST_1234',
    secret_access_key: 'SUPER_SECRET_KEY_987654',
    public_base_url: '',
  })
  assert.equal(saved.has_secret_key, true)
  assert.equal(saved.secret_key_masked, 'SUP****7654')
  assert.equal((saved as any).secretAccessKey, undefined)

  // Updating without secret_access_key preserves stored secret
  saveMediaRelayConfig({ bucket: 'test-bucket-v2' })
  assert.equal(getRedactedMediaRelayConfig().has_secret_key, true)

  const probe = await probeMediaRelayConnection()
  assert.equal(probe.ok, true)

  // Prepare a valid 3-second local WAV file and verify Aliyun Wan (non-inline provider) relays it without PUBLIC_BASE_URL!
  const uploadsDir = path.join(root, 'static', 'uploads')
  await fs.mkdir(uploadsDir, { recursive: true })
  const wavBuf = Buffer.alloc(44 + 16000 * 3)
  wavBuf.write('RIFF'); wavBuf.writeUInt32LE(wavBuf.length - 8, 4); wavBuf.write('WAVEfmt ', 8)
  wavBuf.writeUInt32LE(16, 16); wavBuf.writeUInt16LE(1, 20); wavBuf.writeUInt16LE(1, 22)
  wavBuf.writeUInt32LE(8000, 24); wavBuf.writeUInt32LE(16000, 28); wavBuf.writeUInt16LE(2, 32); wavBuf.writeUInt16LE(16, 34)
  wavBuf.write('data', 36); wavBuf.writeUInt32LE(wavBuf.length - 44, 40)
  await fs.writeFile(path.join(uploadsDir, 'voice.wav'), wavBuf)

  const putsBefore = putCount
  const prepared = await prepareReferenceAudio(['static/uploads/voice.wav'], 'aliyun')
  const relayedUrls1 = await resolveReferenceAudioUrls(prepared, 'aliyun')
  const relayedUrls2 = await uploadLocalMediaToRelay('static/uploads/voice.wav')

  assert.equal(relayedUrls1.length, 1)
  assert.match(relayedUrls1[0], /X-Amz-Algorithm=AWS4-HMAC-SHA256/)
  assert.match(relayedUrls1[0], /X-Amz-Signature=/)
  assert.equal(relayedUrls1[0], relayedUrls2)
  assert.equal(putCount - putsBefore, 1, 'identical content hash must deduplicate and upload only once')

  // Verify the presigned URL is actually readable on the mock S3 server
  const checkGet = await fetch(relayedUrls1[0])
  assert.equal(checkGet.status, 200)
  assert.equal((await checkGet.arrayBuffer()).byteLength, wavBuf.length)
})

test.after(async () => {
  await new Promise<void>(r => s3Mock.close(() => r()))
  await fs.rm(root, { recursive: true, force: true })
})
