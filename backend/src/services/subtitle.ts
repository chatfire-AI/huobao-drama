/**
 * 分镜台词解析与 SRT / ASS 字幕生成服务
 */

export interface DialogueSegment {
  speaker?: string
  text: string
}

export interface SubtitleCue {
  index: number
  startSec: number
  endSec: number
  speaker?: string
  text: string
}

export interface ShotSubtitleInput {
  storyboardNumber: number
  description?: string | null
  durationSec: number
}

/**
 * 从分镜画面描述中提取角色台词与旁白。
 * 兼容常见格式：
 * - 角色名说：「台词」 / 角色名说：“台词” / 角色名：「台词」
 * - 旁白：「内容」 / 旁白：内容
 */
export function extractDialogueFromDescription(description?: string | null): DialogueSegment[] {
  if (!description || !description.trim()) return []
  const segments: DialogueSegment[] = []
  const seen = new Set<string>()

  // 1. 优先提取带引号的角色台词：XXX说：「...」 或 XXX：“...”
  const quotedRe = /([^\s，。！？；：、【】\[\]()（）「」“”"'\n]{1,20}?)(?:（[^）]*）)?(?:轻声|大声|冷声|低声|颤声|微笑着|怒吼道|开口)?(?:说|道|喊|问|答)?\s*[：:]\s*[「“"]([^」”"\n]+)[」”"]/gu
  for (const m of description.matchAll(quotedRe)) {
    const rawSpeaker = m[1]?.trim()
    const text = m[2]?.trim()
    if (!text) continue
    if (rawSpeaker && /^(镜头\d+|画面|动作|环境|氛围|音效|BGM|景别)$/i.test(rawSpeaker)) continue
    const key = `${rawSpeaker || ''}:${text}`
    if (!seen.has(key)) {
      seen.add(key)
      segments.push({
        speaker: rawSpeaker === '旁白' ? undefined : rawSpeaker,
        text,
      })
    }
  }

  // 2. 提取无引号的旁白行：旁白：XXXX（到句号/换行/分号截止）
  const narrationRe = /(?:旁白|画外音|OS)\s*[：:]\s*[「“"]?([^」”"\n。！？!?]+[。！？!?]?)[」”"]?/gu
  for (const m of description.matchAll(narrationRe)) {
    const text = m[1]?.trim().replace(/[」”"]$/, '')
    if (!text) continue
    const anyExisting = [...seen].some(k => k.endsWith(`:${text}`))
    if (!anyExisting) {
      seen.add(`:${text}`)
      segments.push({ text })
    }
  }

  return segments
}

/**
 * 根据分镜序列与各镜头时长构建时间轴对齐的整集字幕列表
 */
export function buildEpisodeSubtitleCues(shots: ShotSubtitleInput[], includeSpeakerPrefix = false): SubtitleCue[] {
  const cues: SubtitleCue[] = []
  let timelineSec = 0
  let cueIndex = 1

  for (const shot of shots) {
    const dur = Math.max(0.5, Number(shot.durationSec) || 5)
    const lines = extractDialogueFromDescription(shot.description)
    if (lines.length > 0) {
      const usableStart = timelineSec + Math.min(0.15, dur * 0.05)
      const usableEnd = timelineSec + dur - Math.min(0.15, dur * 0.05)
      const totalSpan = Math.max(0.3, usableEnd - usableStart)
      const totalChars = lines.reduce((sum, l) => sum + Math.max(2, l.text.length), 0)

      let cursor = usableStart
      lines.forEach((line, idx) => {
        const weight = Math.max(2, line.text.length) / totalChars
        const segDur = idx === lines.length - 1 ? usableEnd - cursor : totalSpan * weight
        const end = Math.min(usableEnd, cursor + Math.max(0.4, segDur))
        const display = includeSpeakerPrefix && line.speaker ? `${line.speaker}：${line.text}` : line.text
        cues.push({
          index: cueIndex++,
          startSec: Number(cursor.toFixed(3)),
          endSec: Number(end.toFixed(3)),
          speaker: line.speaker,
          text: display,
        })
        cursor = end
      })
    }
    timelineSec += dur
  }

  return cues
}

function formatSrtTimestamp(sec: number): string {
  const totalMs = Math.max(0, Math.round(sec * 1000))
  const h = Math.floor(totalMs / 3_600_000)
  const m = Math.floor((totalMs % 3_600_000) / 60_000)
  const s = Math.floor((totalMs % 60_000) / 1000)
  const ms = totalMs % 1000
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')},${String(ms).padStart(3, '0')}`
}

function formatAssTimestamp(sec: number): string {
  const totalCs = Math.max(0, Math.round(sec * 100))
  const h = Math.floor(totalCs / 360_000)
  const m = Math.floor((totalCs % 360_000) / 6000)
  const s = Math.floor((totalCs % 6000) / 100)
  const cs = totalCs % 100
  return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(cs).padStart(2, '0')}`
}

export function formatSrt(cues: SubtitleCue[]): string {
  if (!cues.length) return ''
  return cues
    .map(c => `${c.index}\n${formatSrtTimestamp(c.startSec)} --> ${formatSrtTimestamp(c.endSec)}\n${c.text}\n`)
    .join('\n')
}

export function formatAss(
  cues: SubtitleCue[],
  options: { width?: number; height?: number; title?: string } = {},
): string {
  const width = options.width || 1280
  const height = options.height || 720
  const isPortrait = height > width
  const fontSize = isPortrait ? Math.round(width * 0.052) : Math.round(height * 0.052)
  const marginV = isPortrait ? Math.round(height * 0.12) : Math.round(height * 0.065)

  const header = [
    '[Script Info]',
    `Title: ${options.title || 'Huobao Drama Subtitles'}`,
    'ScriptType: v4.00+',
    `PlayResX: ${width}`,
    `PlayResY: ${height}`,
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,PingFang SC,${fontSize},&H00FFFFFF,&H000000FF,&H00141414,&H64000000,1,0,0,0,100,100,0.5,0,1,2.6,1.0,2,40,40,${marginV},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ]

  const events = cues.map(c => {
    const cleanText = c.text.replace(/\r?\n/g, '\\N').replace(/[{}]/g, '')
    const speaker = (c.speaker || '').replace(/,/g, ' ')
    return `Dialogue: 0,${formatAssTimestamp(c.startSec)},${formatAssTimestamp(c.endSec)},Default,${speaker},0,0,0,,${cleanText}`
  })

  return [...header, ...events, ''].join('\n')
}
