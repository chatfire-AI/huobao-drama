/**
 * 剪映专业版（JianyingPro）草稿包导出服务
 *
 * 零外部依赖构建标准 ZIP 归档，内含：
 * - draft_content.json（主视频轨道 + 对齐的分镜台词字幕轨道）
 * - draft_meta_info.json
 * - Resources/（分镜视频与角色/场景参考图拷贝）
 * - subtitles.srt（独立外挂字幕备份）
 * - README-导入说明.txt
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { eq } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { DATA_ROOT, STORAGE_ROOT } from '../utils/paths.js'
import { probeClipStream, resolveTargetCanvas } from './ffmpeg-merge.js'
import { buildEpisodeSubtitleCues, formatSrt } from './subtitle.js'

function toAbsPath(relativePath: string): string {
  if (path.isAbsolute(relativePath)) return relativePath
  if (relativePath.startsWith('static/')) return path.join(DATA_ROOT, relativePath)
  return path.join(STORAGE_ROOT, relativePath)
}

// ─── 零依赖标准 ZIP（Store 模式，视频本身已 H.264 压缩无需二次 Deflate 耗 CPU） ───

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) {
      c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1)
    }
    table[i] = c >>> 0
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = 0xffffffff
  for (let i = 0; i < buf.length; i++) {
    crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8)
  }
  return (crc ^ 0xffffffff) >>> 0
}

export interface ZipEntryInput {
  name: string
  data: Buffer
}

export function createZipArchiveBuffer(entries: ZipEntryInput[]): Buffer {
  const localParts: Buffer[] = []
  const centralParts: Buffer[] = []
  let offset = 0

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name.replace(/\\/g, '/'), 'utf8')
    const dataBuf = entry.data
    const sum = crc32(dataBuf)

    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0) // Local file header signature
    localHeader.writeUInt16LE(20, 4)         // Version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6)     // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8)          // Compression method: 0 (Store)
    localHeader.writeUInt16LE(0, 10)         // Mod time
    localHeader.writeUInt16LE(0x5421, 12)    // Mod date
    localHeader.writeUInt32LE(sum, 14)       // CRC-32
    localHeader.writeUInt32LE(dataBuf.length, 18) // Compressed size
    localHeader.writeUInt32LE(dataBuf.length, 22) // Uncompressed size
    localHeader.writeUInt16LE(nameBuf.length, 26) // File name length
    localHeader.writeUInt16LE(0, 28)         // Extra field length

    localParts.push(localHeader, nameBuf, dataBuf)

    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // Central directory signature
    centralHeader.writeUInt16LE(20, 4)         // Version made by
    centralHeader.writeUInt16LE(20, 6)         // Version needed
    centralHeader.writeUInt16LE(0x0800, 8)     // UTF-8 flag
    centralHeader.writeUInt16LE(0, 10)         // Compression: Store
    centralHeader.writeUInt16LE(0, 12)
    centralHeader.writeUInt16LE(0x5421, 14)
    centralHeader.writeUInt32LE(sum, 16)
    centralHeader.writeUInt32LE(dataBuf.length, 20)
    centralHeader.writeUInt32LE(dataBuf.length, 24)
    centralHeader.writeUInt16LE(nameBuf.length, 28)
    centralHeader.writeUInt16LE(0, 30)         // Extra length
    centralHeader.writeUInt16LE(0, 32)         // Comment length
    centralHeader.writeUInt16LE(0, 34)         // Disk number
    centralHeader.writeUInt16LE(0, 36)         // Internal attrs
    centralHeader.writeUInt32LE(0, 38)         // External attrs
    centralHeader.writeUInt32LE(offset, 42)    // Relative offset of local header

    centralParts.push(centralHeader, nameBuf)
    offset += localHeader.length + nameBuf.length + dataBuf.length
  }

  const centralSize = centralParts.reduce((acc, b) => acc + b.length, 0)
  const eocd = Buffer.alloc(22)
  eocd.writeUInt32LE(0x06054b50, 0)            // End of central dir signature
  eocd.writeUInt16LE(0, 4)
  eocd.writeUInt16LE(0, 6)
  eocd.writeUInt16LE(entries.length, 8)
  eocd.writeUInt16LE(entries.length, 10)
  eocd.writeUInt32LE(centralSize, 12)
  eocd.writeUInt32LE(offset, 16)
  eocd.writeUInt16LE(0, 20)

  return Buffer.concat([...localParts, ...centralParts, eocd])
}

const upperUuid = () => crypto.randomUUID().toUpperCase()
const secToUs = (sec: number) => Math.max(100_000, Math.round(sec * 1_000_000))

export async function exportEpisodeJianyingDraft(
  episodeId: number,
  storyboardIds?: number[],
): Promise<{ filename: string; zipBuffer: Buffer }> {
  const [episode] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, episodeId))
  if (!episode) throw new Error('剧集不存在')
  const [drama] = await db.select().from(schema.dramas).where(eq(schema.dramas.id, episode.dramaId))

  let storyboards = await db.select().from(schema.storyboards)
    .where(eq(schema.storyboards.episodeId, episodeId))
    .orderBy(schema.storyboards.storyboardNumber)

  if (storyboardIds?.length) {
    const allow = new Set(storyboardIds.map(Number))
    storyboards = storyboards.filter(sb => allow.has(sb.id))
  }

  const readyClips = storyboards
    .map(sb => ({ sb, relUrl: sb.videoUrl || sb.composedVideoUrl }))
    .filter((c): c is { sb: typeof storyboards[number]; relUrl: string } => Boolean(c.relUrl && fs.existsSync(toAbsPath(c.relUrl))))

  if (!readyClips.length) {
    throw new Error('当前剧集暂无已落盘的分镜视频，请先生成视频后再导出剪映草稿')
  }

  const probes = await Promise.all(
    readyClips.map(c => probeClipStream(toAbsPath(c.relUrl), c.sb.duration || 5)),
  )
  const canvas = resolveTargetCanvas(drama?.aspectRatio, episode.resolution, probes[0])

  const draftId = upperUuid()
  const draftFolder = `${(drama?.title || 'HuobaoDrama').replace(/[\\/:*?"<>|]/g, '_')}_EP${String(episode.episodeNumber).padStart(2, '0')}`
  const entries: ZipEntryInput[] = []

  const videoMaterials: any[] = []
  const videoSegments: any[] = []
  let timelineUs = 0

  readyClips.forEach((clip, idx) => {
    const probe = probes[idx]
    const ext = path.extname(clip.relUrl) || '.mp4'
    const resRelName = `Resources/shot_${String(clip.sb.storyboardNumber).padStart(3, '0')}${ext}`
    const absFile = toAbsPath(clip.relUrl)
    const fileBuf = fs.readFileSync(absFile)
    entries.push({ name: `${draftFolder}/${resRelName}`, data: fileBuf })

    const matId = upperUuid()
    const durUs = secToUs(probe.durationSec)

    videoMaterials.push({
      id: matId,
      type: 'video',
      path: `##_draftpath_placeholder_0E685133-18CE-45ED-8CB8-2904A212EC80_##/${resRelName}`,
      material_name: `S${clip.sb.storyboardNumber}_${clip.sb.title || '分镜'}`,
      width: probe.width,
      height: probe.height,
      duration: durUs,
      has_audio: probe.hasAudio,
    })

    videoSegments.push({
      id: upperUuid(),
      material_id: matId,
      visible: true,
      volume: 1.0,
      source_timerange: { start: 0, duration: durUs },
      target_timerange: { start: timelineUs, duration: durUs },
    })

    timelineUs += durUs
  })

  // 构建字幕素材与文本轨道
  const cues = buildEpisodeSubtitleCues(
    readyClips.map((c, idx) => ({
      storyboardNumber: c.sb.storyboardNumber,
      description: c.sb.description,
      durationSec: probes[idx].durationSec,
    })),
  )

  const textMaterials: any[] = []
  const textSegments: any[] = []

  for (const cue of cues) {
    const textMatId = upperUuid()
    const startUs = Math.round(cue.startSec * 1_000_000)
    const durUs = Math.max(200_000, Math.round((cue.endSec - cue.startSec) * 1_000_000))

    textMaterials.push({
      id: textMatId,
      type: 'subtitle',
      content: JSON.stringify({
        text: cue.text,
        styles: [{
          fill: { content: { solid: { color: [1, 1, 1] } } },
          size: 8,
          strokes: [{ content: { solid: { color: [0, 0, 0] } }, width: 0.08 }],
          range: [0, cue.text.length],
        }],
      }),
    })

    textSegments.push({
      id: upperUuid(),
      material_id: textMatId,
      visible: true,
      target_timerange: { start: startUs, duration: durUs },
      clip: { transform: { x: 0, y: -0.78 } },
    })
  }

  const draftContent = {
    id: draftId,
    version: 360000,
    fps: 30.0,
    duration: timelineUs,
    canvas_config: {
      width: canvas.width,
      height: canvas.height,
      ratio: drama?.aspectRatio === '9:16' ? '9:16' : '16:9',
    },
    materials: {
      videos: videoMaterials,
      texts: textMaterials,
      audios: [],
      stickers: [],
    },
    tracks: [
      { id: upperUuid(), type: 'video', attribute: 0, flag: 0, segments: videoSegments },
      ...(textSegments.length
        ? [{ id: upperUuid(), type: 'text', attribute: 0, flag: 0, segments: textSegments }]
        : []),
    ],
  }

  const nowUs = Date.now() * 1000
  const draftMetaInfo = {
    draft_id: draftId,
    draft_name: draftFolder,
    draft_fold_path: '',
    tm_draft_create: nowUs,
    tm_draft_modified: nowUs,
    tm_duration: timelineUs,
    draft_materials: [{ type: 0, value: [] }],
  }

  entries.push({
    name: `${draftFolder}/draft_content.json`,
    data: Buffer.from(JSON.stringify(draftContent, null, 2), 'utf8'),
  })
  entries.push({
    name: `${draftFolder}/draft_meta_info.json`,
    data: Buffer.from(JSON.stringify(draftMetaInfo, null, 2), 'utf8'),
  })

  if (cues.length) {
    entries.push({
      name: `${draftFolder}/subtitles.srt`,
      data: Buffer.from(formatSrt(cues), 'utf8'),
    })
  }

  const readme = [
    `【${draftFolder} — 剪映专业版草稿导入说明】`,
    '',
    '1. 解压本压缩包，得到草稿文件夹：' + draftFolder,
    '2. 将整个文件夹复制到剪映专业版的本地草稿目录：',
    '   - macOS: ~/Movies/JianyingPro/User Data/Projects/com.lveditor.draft/',
    '   - Windows: C:\\Users\\<用户名>\\AppData\\Local\\JianyingPro\\User Data\\Projects\\com.lveditor.draft\\',
    '3. 重启或刷新剪映专业版首页，即可看到该草稿，视频轨与台词字幕轨已自动按分镜时间轴排好。',
    '4. 如需单独导入字幕，压缩包内同时附带了标准 subtitles.srt 文件。',
    '',
  ].join('\n')
  entries.push({
    name: `${draftFolder}/README-导入剪映说明.txt`,
    data: Buffer.from(readme, 'utf8'),
  })

  return {
    filename: `${draftFolder}_jianying_draft.zip`,
    zipBuffer: createZipArchiveBuffer(entries),
  }
}
