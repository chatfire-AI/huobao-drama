/**
 * 角色造型卡（Character Styling Cards）聚合与一致性辅助服务
 *
 * 设计约定：
 * - `characters` 表承载角色的固定样貌（appearance）、共享音色（voice_audio_url）及「默认主造型」（styling / final_prompt / image_url）
 * - `character_stylings` 表承载该角色除默认主造型外的多套造型变体（如晚礼服、战损装、睡衣、古装、少年态等）
 * - 分镜绑定角色时 `storyboard_characters.styling_id = null` 代表默认主造型，非空代表选用指定造型卡
 * - 生成造型卡三视图时，若默认主造型已有图片（`characters.image_url`），自动作为参考图传入以锁死五官与体态一致性
 */
import { and, asc, inArray, isNull } from 'drizzle-orm'
import { db, schema } from '../db/index.js'
import { toSnakeCase } from '../utils/transform.js'

type CharacterRow = typeof schema.characters.$inferSelect
type StylingRow = typeof schema.characterStylings.$inferSelect

export async function getStylingsByCharacterIds(characterIds: number[]): Promise<Map<number, StylingRow[]>> {
  const uniqueIds = [...new Set(characterIds.filter(id => Number.isInteger(id) && id > 0))]
  const map = new Map<number, StylingRow[]>()
  if (!uniqueIds.length) return map

  const rows = await db.select()
    .from(schema.characterStylings)
    .where(and(
      inArray(schema.characterStylings.characterId, uniqueIds),
      isNull(schema.characterStylings.deletedAt),
    ))
    .orderBy(asc(schema.characterStylings.sortOrder), asc(schema.characterStylings.id))

  for (const row of rows) {
    const list = map.get(row.characterId) || []
    list.push(row)
    map.set(row.characterId, list)
  }
  return map
}

export async function serializeCharactersWithStylings(chars: CharacterRow[]) {
  const stylingsMap = await getStylingsByCharacterIds(chars.map(c => c.id))
  return chars.map(char => ({
    ...toSnakeCase(char),
    stylings: (stylingsMap.get(char.id) || []).map(s => toSnakeCase(s)),
  }))
}

/**
 * 构建使用「默认主形象图」垫图锁脸时的三视图提示词增强指令
 * 当 hasReferencePortrait 为 true 时，明确指示生图模型锁定参考图中的五官、骨相、年龄感与体态，仅替换妆造。
 */
export function buildAnchoredStylingImagePrompt(basePrompt: string, hasReferencePortrait: boolean): string {
  const clean = (basePrompt || '').trim()
  if (!hasReferencePortrait || !clean) return clean
  const anchorDirective = 'Strictly preserve the exact same facial features, face structure, eye shape, age impression, and body proportions of the character from the reference turnaround sheet; only replace hairstyle, clothing, makeup, and accessories with the new styling'
  return `${anchorDirective}, ${clean}`
}
