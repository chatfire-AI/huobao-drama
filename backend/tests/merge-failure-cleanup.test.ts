import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import fss from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { eq } from 'drizzle-orm'

// Isolated DB/storage; never read or modify user tasks/configurations.
const root = fss.mkdtempSync(path.join(os.tmpdir(), 'huobao-merge-cleanup-'))
process.env.SQLITE_PATH = path.join(root, 'tasks.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'
// 真实 ffprobe-static 用于镜头探测；ffmpeg 走包装脚本：
// - 可用性探测（-version）、fluent-ffmpeg 的能力探测（-formats/-encoders）
//   与海报帧提取正常放行；
// - 置 HUAOBAO_TEST_KILL_MERGE=1 时，仅对「输出为 .mp4」的调用（拼接编码）
//   注入中断：把真实 ffmpeg 拉起并在编码中途杀死。失败必须发生在输出文件
//   已创建之后（真正的半成品），而不是在输入探测阶段——这样才能验证
//   「拼接失败后清理半成品输出」的行为。
const require = createRequire(import.meta.url)
const realFfmpegBin = require('ffmpeg-static') as unknown as string
const killWrapper = path.join(root, 'ffmpeg-kill-mid-encode.sh')
fss.writeFileSync(killWrapper, [
  '#!/bin/sh',
  `REAL='${realFfmpegBin.replace(/'/g, "'\\''")}'`,
  'if [ "$1" = "-version" ]; then',
  '  exec "$REAL" "$@"',
  'fi',
  'if [ "$HUAOBAO_TEST_KILL_MERGE" = "1" ]; then',
  '  out=; for a in "$@"; do out="$a"; done',
  '  case "$out" in',
  '    *.mp4)',
  '      "$REAL" "$@" &',
  '      pid=$!',
  '      sleep 1',
  '      kill "$pid" 2>/dev/null',
  '      wait "$pid" 2>/dev/null',
  '      exit 1',
  '      ;;',
  '  esac',
  'fi',
  'exec "$REAL" "$@"',
].join('\n'), { mode: 0o755 })
process.env.FFMPEG_BIN = killWrapper

const { db, schema } = await import('../src/db/index.ts')
const { mergeEpisodeVideos } = await import('../src/services/ffmpeg-merge.ts')

const staticRoot = path.join(root, 'static')
const tempDir = path.join(staticRoot, 'temp')
const mergedDir = path.join(staticRoot, 'merged')

async function dirEntries(dir: string): Promise<string[]> {
  try { return await fs.readdir(dir) } catch { return [] }
}

function encodeClip(file: string, seconds: string, size: string, rate: string): Promise<void> {
  // 带音轨：同规格片段才会走 concat 快速通道（生成 concat 列表文件）
  return new Promise((resolve, reject) => {
    spawn(realFfmpegBin, [
      '-y',
      '-f', 'lavfi', '-i', `testsrc=duration=${seconds}:size=${size}:rate=${rate}`,
      '-f', 'lavfi', '-i', `sine=frequency=440:duration=${seconds}`,
      '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-preset', 'ultrafast', '-c:a', 'aac',
      '-shortest', file,
    ], { stdio: 'ignore' })
      .on('close', code => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited ${code}`))))
  })
}

const ts = new Date().toISOString()

async function seedStoryboard(episodeId: number, number: number, videoUrl: string | null) {
  return db.insert(schema.storyboards).values({
    episodeId, storyboardNumber: number, videoUrl, createdAt: ts, updatedAt: ts,
  }).returning().get()
}

function mergeRow(episodeId: number) {
  return db.select().from(schema.videoMerges).where(eq(schema.videoMerges.episodeId, episodeId)).get()!
}

async function waitForMergeStatus(episodeId: number, status: string) {
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const row = mergeRow(episodeId)
    if (row?.status === status) return row
    await new Promise(r => setTimeout(r, 50))
  }
  assert.fail(`merge for episode ${episodeId} did not reach ${status}: ${JSON.stringify(mergeRow(episodeId))}`)
}

async function seedEpisode(id: number) {
  const existing = db.select().from(schema.episodes).where(eq(schema.episodes.id, id)).get()
  if (!existing) {
    db.insert(schema.episodes).values({ id, dramaId: 1, episodeNumber: 1, title: `ep-${id}`, createdAt: ts, updatedAt: ts }).run()
  }
}

test('failed merge leaves no concat list file or partial output behind', async () => {
  await seedEpisode(101)
  // 两个可正常探测、可正常编码的真实片段（720p/12s：拼接重编码耗时数秒）；
  // 失败由包装脚本在编码中途杀死 ffmpeg 注入，确保失败发生时
  // static/merged 已有半成品输出（此前会永久残留）
  const clipA = `static/videos/clip-a-${101}.mp4`
  const clipB = `static/videos/clip-b-${101}.mp4`
  fss.mkdirSync(path.dirname(path.join(root, clipA)), { recursive: true })
  await encodeClip(path.join(root, clipA), '12', '1280x720', '30')
  await encodeClip(path.join(root, clipB), '12', '1280x720', '30')
  await seedStoryboard(101, 1, clipA)
  await seedStoryboard(101, 2, clipB)

  // 快照差值断言：只看本次合并新增的文件，避免与其它用例的目录状态耦合
  const beforeTemp = new Set(await dirEntries(tempDir))
  const beforeMerged = new Set(await dirEntries(mergedDir))

  process.env.HUAOBAO_TEST_KILL_MERGE = '1'
  await mergeEpisodeVideos(101, 1)
  await waitForMergeStatus(101, 'failed')
  delete process.env.HUAOBAO_TEST_KILL_MERGE

  const tempLeftovers = (await dirEntries(tempDir)).filter(f => f.endsWith('.txt') && !beforeTemp.has(f))
  const mergedLeftovers = (await dirEntries(mergedDir)).filter(f => f.endsWith('.mp4') && !beforeMerged.has(f))
  assert.deepEqual(
    { temp: tempLeftovers, merged: mergedLeftovers },
    { temp: [], merged: [] },
    '拼接失败后 static/temp 的 concat 列表与 static/merged 的半成品输出都应被清理',
  )
})

test('successful merge still completes, records output and keeps temp clean', async () => {
  await seedEpisode(102)
  fss.mkdirSync(path.join(staticRoot, 'videos'), { recursive: true })
  const clipA = `static/videos/clip-c-${102}.mp4`
  const clipB = `static/videos/clip-d-${102}.mp4`
  await encodeClip(path.join(root, clipA), '1', '320x240', '10')
  await encodeClip(path.join(root, clipB), '1', '320x240', '10')
  await seedStoryboard(102, 1, clipA)
  await seedStoryboard(102, 2, clipB)

  const beforeTemp = new Set(await dirEntries(tempDir))

  await mergeEpisodeVideos(102, 1)
  const row = await waitForMergeStatus(102, 'completed')

  assert.match(String(row.mergedUrl), /^static\/merged\/.+\.mp4$/)
  assert.ok(fss.existsSync(path.join(root, String(row.mergedUrl))), '合并产物应真实落盘')
  assert.ok((row.duration ?? 0) >= 1, '合并产物时长应可探测')
  const episode = db.select().from(schema.episodes).where(eq(schema.episodes.id, 102)).get()!
  assert.equal(episode.videoUrl, row.mergedUrl)
  const tempLeftovers = (await dirEntries(tempDir)).filter(f => f.endsWith('.txt') && !beforeTemp.has(f))
  assert.deepEqual(tempLeftovers, [], '成功路径同样不应残留 concat 列表文件')
})
