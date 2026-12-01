import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { success, badRequest } from '../utils/response.js'
import { saveUploadedFile, generateImageThumb } from '../utils/storage.js'
import { AUDIO_MAX_BYTES, AudioUploadError, saveAudioUpload } from '../utils/audio-upload.js'

const app = new Hono()

const IMAGE_EXT = new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif'])
const IMAGE_MIME = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const IMAGE_MAX = 20 * 1024 * 1024 // 20MB

const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.m4v'])
const VIDEO_MIME = new Set(['video/mp4', 'video/quicktime', 'video/webm', 'video/x-m4v'])
const VIDEO_MAX = 50 * 1024 * 1024 // 50MB

function extOf(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

/** 校验常见栅格图片文件头 Magic Bytes，防止伪造扩展名上传非图片内容 */
export function hasValidImageMagicBytes(buf: Uint8Array): boolean {
  if (buf.length < 12) return false
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return true
  // JPEG: FF D8 FF
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return true
  // GIF: GIF87a / GIF89a
  if (buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38) return true
  // WEBP: RIFF....WEBP
  if (
    buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
    buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    return true
  }
  return false
}

// POST /upload/image — 带请求体流控、扩展名与文件头校验
app.post(
  '/image',
  bodyLimit({
    maxSize: IMAGE_MAX + 64 * 1024,
    onError: c => badRequest(c, '图片文件大小不能超过 20MB'),
  }),
  async (c) => {
    const body = await c.req.parseBody()
    const file = body['file']

    if (!file || !(file instanceof File)) {
      return badRequest(c, '文件必填')
    }

    const ext = extOf(file.name)
    const mimeKnown = file.type && file.type !== 'application/octet-stream'
    if (!IMAGE_EXT.has(ext) || (mimeKnown && !IMAGE_MIME.has(file.type))) {
      return badRequest(c, `仅支持 ${Array.from(IMAGE_EXT).join('/')} 格式的图片文件`)
    }

    const buffer = await file.arrayBuffer()
    if (!buffer.byteLength) {
      return badRequest(c, '图片文件内容不能为空')
    }
    if (buffer.byteLength > IMAGE_MAX) {
      return badRequest(c, '图片文件大小不能超过 20MB')
    }
    if (!hasValidImageMagicBytes(new Uint8Array(buffer))) {
      return badRequest(c, '图片文件头校验失败，请上传有效的 PNG/JPG/WEBP/GIF 图片')
    }

    const path = await saveUploadedFile(buffer, 'uploads', file.name)
    // 同步生成列表页缩略图，上传图与生图走同一套展示链路（失败不影响上传结果）
    await generateImageThumb(path)
    return success(c, { url: `/${path}`, path })
  },
)

async function saveMediaUpload(
  c: any,
  kind: 'video' | 'audio',
  allowedExt: Set<string>,
  allowedMime: Set<string>,
  maxBytes: number,
) {
  const body = await c.req.parseBody()
  const file = body['file']
  if (!file || !(file instanceof File)) {
    return badRequest(c, '文件必填')
  }
  const label = kind === 'video' ? '视频' : '音频'
  const ext = extOf(file.name)
  // MIME 可伪造，扩展名兜底；空 / octet-stream 视为未知类型，仅按扩展名校验
  const mimeKnown = file.type && file.type !== 'application/octet-stream'
  if (!allowedExt.has(ext) || (mimeKnown && !allowedMime.has(file.type))) {
    return badRequest(c, `仅支持 ${Array.from(allowedExt).join('/')} 格式的${label}文件`)
  }
  const buffer = await file.arrayBuffer()
  if (!buffer.byteLength) {
    return badRequest(c, `${label}文件内容不能为空`)
  }
  if (buffer.byteLength > maxBytes) {
    return badRequest(c, `${label}文件大小不能超过 ${Math.round(maxBytes / 1024 / 1024)}MB`)
  }
  const path = await saveUploadedFile(buffer, 'uploads', file.name)
  return success(c, { url: `/${path}`, path })
}

// POST /upload/video — 参考视频上传（前置流控避免超大请求撑爆内存）
app.post(
  '/video',
  bodyLimit({
    maxSize: VIDEO_MAX + 64 * 1024,
    onError: c => badRequest(c, '视频文件大小不能超过 50MB'),
  }),
  async (c) => saveMediaUpload(c, 'video', VIDEO_EXT, VIDEO_MIME, VIDEO_MAX),
)

// POST /upload/audio — 参考音频上传（Seedance 多模态参考用）
app.post('/audio', bodyLimit({ maxSize: AUDIO_MAX_BYTES + 64 * 1024,
  onError: c => badRequest(c, '音频文件大小不能超过 20MB'),
}), async (c) => {
  try {
    const body = await c.req.parseBody()
    return success(c, await saveAudioUpload(body.file))
  } catch (error) {
    if (error instanceof AudioUploadError) return badRequest(c, error.message)
    throw error
  }
})

export default app
