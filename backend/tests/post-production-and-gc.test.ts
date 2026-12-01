import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'huobao-postprod-'))
process.env.SQLITE_PATH = path.join(root, 'huobao.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = path.join(root, 'static')
process.env.MYSQL_AUTO_IMPORT = 'false'

const { db, schema } = await import('../src/db/index.ts')
const {
  extractDialogueFromDescription,
  buildEpisodeSubtitleCues,
  formatSrt,
  formatAss,
} = await import('../src/services/subtitle.ts')
const { needsNormalizedFilterGraph, resolveTargetCanvas } = await import('../src/services/ffmpeg-merge.ts')
const { createZipArchiveBuffer, exportEpisodeJianyingDraft } = await import('../src/services/jianying-export.ts')
const {
  captureScriptSnapshot,
  captureStoryboardsSnapshot,
  listEpisodeSnapshots,
  restoreEpisodeSnapshot,
} = await import('../src/services/snapshots.ts')
const { scanOrphanedMedia, runStorageGarbageCollection } = await import('../src/services/storage-gc.ts')

test('subtitle service extracts dialogues/narration and formats valid SRT & ASS', () => {
  const desc = '【镜头1】特写，林小雨（含泪）说：「我绝不会放弃！」【镜头2】远景，旁白：夜色吞没了整座城市。'
  const lines = extractDialogueFromDescription(desc)
  assert.equal(lines.length, 2)
  assert.equal(lines[0].speaker, '林小雨')
  assert.equal(lines[0].text, '我绝不会放弃！')
  assert.equal(lines[1].text, '夜色吞没了整座城市。')

  const cues = buildEpisodeSubtitleCues([
    { storyboardNumber: 1, description: desc, durationSec: 8 },
    { storyboardNumber: 2, description: '【镜头1】纯空镜无台词', durationSec: 4 },
    { storyboardNumber: 3, description: '陈默冷声道：“太晚了。”', durationSec: 6 },
  ])
  assert.equal(cues.length, 3)
  assert.ok(cues[0].startSec >= 0 && cues[1].endSec <= 8)
  assert.ok(cues[2].startSec >= 12 && cues[2].endSec <= 18)

  const srt = formatSrt(cues)
  assert.match(srt, /00:00:/)
  assert.match(srt, /我绝不会放弃！/)
  assert.match(srt, /太晚了。/)

  const ass = formatAss(cues, { width: 1080, height: 1920, title: 'EP01' })
  assert.match(ass, /PlayResX: 1080/)
  assert.match(ass, /PlayResY: 1920/)
  assert.match(ass, /Dialogue: 0,/)
})

test('FFmpeg normalization detector triggers on missing audio or heterogeneous dimensions', () => {
  const uniform = [
    { filePath: 'a.mp4', width: 1280, height: 720, pixFmt: 'yuv420p', hasAudio: true, durationSec: 5 },
    { filePath: 'b.mp4', width: 1280, height: 720, pixFmt: 'yuv420p', hasAudio: true, durationSec: 6 },
  ]
  assert.equal(needsNormalizedFilterGraph(uniform, false), false)
  assert.equal(needsNormalizedFilterGraph(uniform, true), true)

  const missingAudio = [
    uniform[0],
    { ...uniform[1], hasAudio: false },
  ]
  assert.equal(needsNormalizedFilterGraph(missingAudio, false), true)

  const mixedRes = [
    uniform[0],
    { ...uniform[1], width: 1920, height: 1080 },
  ]
  assert.equal(needsNormalizedFilterGraph(mixedRes, false), true)

  assert.deepEqual(resolveTargetCanvas('9:16', '1080p'), { width: 1080, height: 1920 })
  assert.deepEqual(resolveTargetCanvas('16:9', '720p'), { width: 1280, height: 720 })
})

test('snapshots capture, deduplicate, and atomically restore script & storyboards', async () => {
  const ts = new Date().toISOString()
  const drama = db.insert(schema.dramas).values({
    title: '快照测试剧',
    aspectRatio: '9:16',
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  const ep = db.insert(schema.episodes).values({
    dramaId: drama.id,
    episodeNumber: 1,
    title: '第1集',
    scriptContent: '## S01 | 内景 · 办公室 | 夜\n林小雨：初版剧本台词',
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  const snap1 = await captureScriptSnapshot(ep.id, '初版备份')
  const snapDup = await captureScriptSnapshot(ep.id, '重复备份')
  assert.ok(snap1)
  assert.equal(snap1, snapDup, 'identical script content should reuse latest snapshot')

  db.update(schema.episodes)
    .set({ scriptContent: '## S01 | 外景 · 街道 | 日\n被覆盖的新剧本' })
    .where(eq(schema.episodes.id, ep.id))
    .run()

  await restoreEpisodeSnapshot(ep.id, snap1!)
  const restoredEp = db.select().from(schema.episodes).where(eq(schema.episodes.id, ep.id)).get()!
  assert.match(restoredEp.scriptContent || '', /初版剧本台词/)

  // Storyboard snapshot & restore with character bindings
  const char = db.insert(schema.characters).values({
    dramaId: drama.id,
    name: '林小雨',
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()

  const sb = db.insert(schema.storyboards).values({
    episodeId: ep.id,
    storyboardNumber: 1,
    description: '林小雨说：「保留这句精修台词」',
    videoPrompt: '@林小雨 推门而入',
    videoUrl: 'static/videos/shot1.mp4',
    duration: 8,
    createdAt: ts,
    updatedAt: ts,
  }).returning().get()
  db.insert(schema.storyboardCharacters).values({ storyboardId: sb.id, characterId: char.id }).run()

  const sbSnapId = await captureStoryboardsSnapshot(ep.id, '重拆前备份')
  assert.ok(sbSnapId)

  // Wipe storyboards to simulate bad re-breakdown
  db.delete(schema.storyboardCharacters).where(eq(schema.storyboardCharacters.storyboardId, sb.id)).run()
  db.delete(schema.storyboards).where(eq(schema.storyboards.episodeId, ep.id)).run()
  assert.equal(db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, ep.id)).all().length, 0)

  await restoreEpisodeSnapshot(ep.id, sbSnapId!)
  const restoredSbs = db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, ep.id)).all()
  assert.equal(restoredSbs.length, 1)
  assert.equal(restoredSbs[0].videoUrl, 'static/videos/shot1.mp4')
  const restoredLinks = db.select().from(schema.storyboardCharacters).where(eq(schema.storyboardCharacters.storyboardId, restoredSbs[0].id)).all()
  assert.equal(restoredLinks.length, 1)
  assert.equal(restoredLinks[0].characterId, char.id)

  const list = await listEpisodeSnapshots(ep.id)
  assert.ok(list.length >= 2)
})

test('JianyingPro draft exporter packages valid ZIP with video & subtitle tracks, and Storage GC cleans only aged orphans', async () => {
  const videosDir = path.join(root, 'static', 'videos')
  const imagesDir = path.join(root, 'static', 'images')
  await fs.mkdir(videosDir, { recursive: true })
  await fs.mkdir(imagesDir, { recursive: true })

  // Referenced shot video for episode 1 created in previous test
  const activeVideoFile = path.join(videosDir, 'shot1.mp4')
  await fs.writeFile(activeVideoFile, Buffer.from('fake-mp4-video-payload'))

  // Export Jianying draft ZIP
  const [ep] = db.select().from(schema.episodes).all()
  const { filename, zipBuffer } = await exportEpisodeJianyingDraft(ep.id)
  assert.match(filename, /_jianying_draft\.zip$/)
  // Verify PK\x03\x04 ZIP header & embedded JSON filenames
  assert.equal(zipBuffer.readUInt32LE(0), 0x04034b50)
  const zipAscii = zipBuffer.toString('utf8')
  assert.match(zipAscii, /draft_content\.json/)
  assert.match(zipAscii, /draft_meta_info\.json/)
  assert.match(zipAscii, /Resources\/shot_001\.mp4/)
  assert.match(zipAscii, /subtitles\.srt/)

  // Create aged orphan image (> 48h old) vs fresh orphan image (< 1min old)
  const agedOrphan = path.join(imagesDir, 'abandoned-old.png')
  const freshFile = path.join(imagesDir, 'uploading-now.png')
  await fs.writeFile(agedOrphan, Buffer.alloc(1024, 1))
  await fs.writeFile(freshFile, Buffer.alloc(512, 2))
  const twoDaysAgo = new Date(Date.now() - 48 * 3_600_000)
  await fs.utimes(agedOrphan, twoDaysAgo, twoDaysAgo)
  await fs.utimes(activeVideoFile, twoDaysAgo, twoDaysAgo)

  const scan = await scanOrphanedMedia()
  assert.equal(scan.totalFiles, 1, 'only aged unreferenced file should be flagged; active shot1.mp4 and fresh file must be spared')
  assert.equal(scan.items[0].relativePath, 'static/images/abandoned-old.png')

  const gcRes = await runStorageGarbageCollection()
  assert.equal(gcRes.deletedFiles, 1)
  assert.equal(gcRes.freedBytes, 1024)

  // Verify active & fresh files remain untouched
  await assert.doesNotReject(() => fs.stat(activeVideoFile))
  await assert.doesNotReject(() => fs.stat(freshFile))
  await assert.rejects(() => fs.stat(agedOrphan))
})

test('createZipArchiveBuffer produces valid EOCD footer', () => {
  const zip = createZipArchiveBuffer([{ name: 'hello.txt', data: Buffer.from('world') }])
  assert.equal(zip.readUInt32LE(0), 0x04034b50)
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50)
})

test.after(async () => {
  await fs.rm(root, { recursive: true, force: true })
})
