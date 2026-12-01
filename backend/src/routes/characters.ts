import { Hono } from 'hono'
import { bodyLimit } from 'hono/body-limit'
import { and, asc, eq, isNull } from 'drizzle-orm'
import fs from 'node:fs/promises'
import { db, getInsertId, schema } from '../db/index.js'
import { success, created, badRequest, notFound, now } from '../utils/response.js'
import { AUDIO_MAX_BYTES, AudioUploadError, saveAudioUpload } from '../utils/audio-upload.js'
import { getAbsolutePath } from '../utils/storage.js'
import { toSnakeCase, toSnakeCaseArray } from '../utils/transform.js'
import { generateImage } from '../services/generation.js'
import { getDramaStylePrompt } from '../services/style-preset.js'
import { ensureCharacterFinalPrompt, ensureCharacterStylingFinalPrompt } from '../services/final-prompt.js'
import { buildAnchoredStylingImagePrompt, getStylingsByCharacterIds } from '../services/character-stylings.js'
import { logTaskError, logTaskStart, logTaskSuccess } from '../utils/task-logger.js'

const app = new Hono()
const CHARACTER_IMAGE_SIZE = '1920x1080'

// 用户上传的角色音色样本独立于生图和 AI 提取，跨剧集复用同一个角色绑定。
app.post('/:id/voice', bodyLimit({ maxSize: AUDIO_MAX_BYTES + 64 * 1024,
  onError: c => badRequest(c, '音频文件大小不能超过 20MB'),
}), async c => {
  const id = Number(c.req.param('id'))
  if (!Number.isSafeInteger(id) || id <= 0) return badRequest(c, '角色编号无效')
  const condition = and(eq(schema.characters.id, id), isNull(schema.characters.deletedAt))
  const char = db.select({ id: schema.characters.id }).from(schema.characters).where(condition).get()
  if (!char) return notFound(c, '角色不存在')
  let uploadedPath: string | undefined
  try {
    const body = await c.req.parseBody()
    const audio = await saveAudioUpload(body.file)
    uploadedPath = audio.path
    const updated = db.update(schema.characters)
      .set({ voiceAudioUrl: audio.path, voiceAudioName: audio.name, updatedAt: now() })
      .where(condition).returning({ id: schema.characters.id }).get()
    if (!updated) {
      await fs.unlink(getAbsolutePath(audio.path))
      return notFound(c, '角色不存在')
    }
    return success(c, { voice_audio_url: audio.path, voice_audio_name: audio.name })
  } catch (error) {
    if (uploadedPath) await fs.unlink(getAbsolutePath(uploadedPath)).catch(() => {})
    if (error instanceof AudioUploadError) return badRequest(c, error.message)
    throw error
  }
})

// 只移除角色绑定，不删除可能仍被引用的媒体文件。
app.delete('/:id/voice', async c => {
  const id = Number(c.req.param('id'))
  if (!Number.isSafeInteger(id) || id <= 0) return badRequest(c, '角色编号无效')
  const updated = db.update(schema.characters)
    .set({ voiceAudioUrl: null, voiceAudioName: null, updatedAt: now() })
    .where(and(eq(schema.characters.id, id), isNull(schema.characters.deletedAt)))
    .returning({ id: schema.characters.id }).get()
  if (!updated) return notFound(c, '角色不存在')
  return success(c, { voice_audio_url: null, voice_audio_name: null })
})

// POST /characters — 手动新增角色（传入 episode_id 时关联到该集）
app.post('/', async (c) => {
  const body = await c.req.json()
  if (!body.drama_id) return badRequest(c, 'drama_id 必填')
  if (!body.name?.trim()) return badRequest(c, '名称必填')
  const ts = now()
  const res = await db.insert(schema.characters).values({
    name: body.name.trim(),
    role: body.role || '',
    description: body.description || '',
    appearance: body.appearance || '',
    styling: body.styling || '',
    dramaId: body.drama_id,
    createdAt: ts,
    updatedAt: ts,
  })
  const charId = getInsertId(res)
  if (body.episode_id) {
    const existing = await db.select().from(schema.episodeCharacters)
      .where(and(eq(schema.episodeCharacters.episodeId, Number(body.episode_id)), eq(schema.episodeCharacters.characterId, charId)))
    if (!existing.length) {
      await db.insert(schema.episodeCharacters).values({ episodeId: Number(body.episode_id), characterId: charId, createdAt: ts })
    }
  }
  const [row] = await db.select().from(schema.characters).where(eq(schema.characters.id, charId))
  return created(c, { ...toSnakeCase(row), stylings: [] })
})

function characterImagePrompt(char: typeof schema.characters.$inferSelect, stylePrompt = '') {
  return [
    stylePrompt || '',
    char.name,
    char.appearance || char.description || '人物立绘',
    char.styling || '',
    '16:9 横版角色定妆照',
    '半身角色海报构图',
    '正面',
    '高质量',
    '白色背景',
  ].filter(Boolean).join(', ')
}

function characterStylingImagePrompt(
  char: typeof schema.characters.$inferSelect,
  stylingCard: typeof schema.characterStylings.$inferSelect,
  stylePrompt = '',
) {
  return [
    stylePrompt || '',
    `${char.name}（${stylingCard.name}）`,
    char.appearance || char.description || '人物立绘',
    stylingCard.styling || '',
    '16:9 横版角色定妆照',
    '半身角色海报构图',
    '正面',
    '高质量',
    '白色背景',
  ].filter(Boolean).join(', ')
}

// PUT /characters/:id
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const updates: Record<string, any> = { updatedAt: now() }
  for (const key of ['name', 'role', 'description', 'appearance', 'styling', 'imageUrl', 'localPath']) {
    const snakeKey = key.replace(/[A-Z]/g, m => '_' + m.toLowerCase())
    if (snakeKey in body) updates[key] = body[snakeKey]
    else if (key in body) updates[key] = body[key]
  }
  // 手动编辑最终提示词时以传入值为准；未传入则保留原值（修改信息时不再自动置空）
  if (body.final_prompt !== undefined) updates.finalPrompt = body.final_prompt || null
  else if (body.finalPrompt !== undefined) updates.finalPrompt = body.finalPrompt || null
  await db.update(schema.characters).set(updates).where(eq(schema.characters.id, id))
  return success(c)
})

// DELETE /characters/:id
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  await db.update(schema.characters).set({ deletedAt: now() }).where(eq(schema.characters.id, id))
  return success(c)
})

// POST /characters/:id/generate-image
app.post('/:id/generate-image', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const [char] = await db.select().from(schema.characters).where(eq(schema.characters.id, id))
  if (!char) return badRequest(c, '角色不存在')
  if (!body.episode_id) return badRequest(c, 'episode_id 必填')

  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, Number(body.episode_id)))
  if (!ep) return badRequest(c, '剧集不存在')

  const stylePrompt = await getDramaStylePrompt(char.dramaId)
  const finalPrompt = await ensureCharacterFinalPrompt(char, ep.id, false, { model: body.text_model, configId: body.text_config_id ?? undefined })
  const prompt = finalPrompt || characterImagePrompt(char, stylePrompt)
  try {
    logTaskStart('CharacterImage', 'generate', { characterId: id, episodeId: ep.id, dramaId: char.dramaId })
    const genId = await generateImage({ characterId: id, dramaId: char.dramaId, prompt, model: body.model, size: CHARACTER_IMAGE_SIZE, configId: body.config_id ?? ep.imageConfigId ?? undefined })
    logTaskSuccess('CharacterImage', 'generate', { characterId: id, generationId: genId })
    return success(c, { image_generation_id: genId })
  } catch (err: any) {
    logTaskError('CharacterImage', 'generate', { characterId: id, error: err.message })
    return badRequest(c, err.message)
  }
})

// POST /characters/:id/generate-prompt — 独立生成/重新生成三视图最终提示词（不生图）
app.post('/:id/generate-prompt', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const [char] = await db.select().from(schema.characters).where(eq(schema.characters.id, id))
  if (!char) return badRequest(c, '角色不存在')
  if (!body.episode_id) return badRequest(c, 'episode_id 必填')

  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, Number(body.episode_id)))
  if (!ep) return badRequest(c, '剧集不存在')

  logTaskStart('FinalPrompt', 'character-generate', { characterId: id, episodeId: ep.id, force: !!body.force })
  const finalPrompt = await ensureCharacterFinalPrompt(char, ep.id, !!body.force, { model: body.text_model, configId: body.text_config_id ?? undefined })
  if (!finalPrompt) {
    logTaskError('FinalPrompt', 'character-generate', { characterId: id, error: 'agent returned empty prompt' })
    return badRequest(c, '最终提示词生成失败，请重试')
  }
  logTaskSuccess('FinalPrompt', 'character-generate', { characterId: id })
  return success(c, { final_prompt: finalPrompt })
})

// POST /characters/batch-generate-images
app.post('/batch-generate-images', async (c) => {
  const body = await c.req.json()
  const ids: number[] = body.character_ids || []
  const includeStylings = body.include_stylings !== false
  if (!body.episode_id) return badRequest(c, 'episode_id 必填')
  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, Number(body.episode_id)))
  if (!ep) return badRequest(c, '剧集不存在')
  const results: number[] = []
  const stylePrompt = await getDramaStylePrompt(ep.dramaId)
  const stylingsMap = includeStylings ? await getStylingsByCharacterIds(ids) : new Map()
  for (const cid of ids) {
    const [char] = await db.select().from(schema.characters).where(eq(schema.characters.id, cid))
    if (!char || char.deletedAt) continue
    if (!char.imageUrl) {
      const finalPrompt = await ensureCharacterFinalPrompt(char, ep.id, false, { model: body.text_model, configId: body.text_config_id ?? undefined })
      const prompt = finalPrompt || characterImagePrompt(char, stylePrompt)
      try {
        const genId = await generateImage({ characterId: cid, dramaId: char.dramaId, prompt, model: body.model, size: CHARACTER_IMAGE_SIZE, configId: body.config_id ?? ep.imageConfigId ?? undefined })
        results.push(genId)
      } catch {}
    }
    if (includeStylings) {
      const stylings = stylingsMap.get(cid) || []
      for (const st of stylings) {
        if (st.imageUrl) continue
        const stFinalPrompt = await ensureCharacterStylingFinalPrompt(char, st, ep.id, false, { model: body.text_model, configId: body.text_config_id ?? undefined })
        const rawPrompt = stFinalPrompt || characterStylingImagePrompt(char, st, stylePrompt)
        const hasBasePortrait = Boolean(char.imageUrl?.trim())
        const prompt = buildAnchoredStylingImagePrompt(rawPrompt, hasBasePortrait)
        try {
          const genId = await generateImage({
            characterId: cid,
            stylingId: st.id,
            dramaId: char.dramaId,
            prompt,
            referenceImages: hasBasePortrait ? [char.imageUrl!] : undefined,
            model: body.model,
            size: CHARACTER_IMAGE_SIZE,
            configId: body.config_id ?? ep.imageConfigId ?? undefined,
          })
          results.push(genId)
        } catch {}
      }
    }
  }
  logTaskSuccess('CharacterImage', 'batch-generate', { episodeId: ep.id, requested: ids.length, started: results.length })
  return success(c, { count: results.length, ids: results })
})

// ─── 角色造型卡（Character Styling Cards）管理与生成接口 ───────────────────────

// GET /characters/:id/stylings — 获取角色下全部未删除的造型卡
app.get('/:id/stylings', async (c) => {
  const charId = Number(c.req.param('id'))
  if (!Number.isSafeInteger(charId) || charId <= 0) return badRequest(c, '角色编号无效')
  const [char] = await db.select().from(schema.characters).where(and(eq(schema.characters.id, charId), isNull(schema.characters.deletedAt)))
  if (!char) return notFound(c, '角色不存在')
  const rows = await db.select().from(schema.characterStylings)
    .where(and(eq(schema.characterStylings.characterId, charId), isNull(schema.characterStylings.deletedAt)))
    .orderBy(asc(schema.characterStylings.sortOrder), asc(schema.characterStylings.id))
  return success(c, toSnakeCaseArray(rows))
})

// POST /characters/:id/stylings — 手动新增角色造型卡
app.post('/:id/stylings', async (c) => {
  const charId = Number(c.req.param('id'))
  if (!Number.isSafeInteger(charId) || charId <= 0) return badRequest(c, '角色编号无效')
  const [char] = await db.select().from(schema.characters).where(and(eq(schema.characters.id, charId), isNull(schema.characters.deletedAt)))
  if (!char) return notFound(c, '角色不存在')
  const body = await c.req.json()
  const name = String(body.name || '').trim()
  if (!name) return badRequest(c, '造型名称必填')
  const ts = now()
  const existing = await db.select({ sortOrder: schema.characterStylings.sortOrder })
    .from(schema.characterStylings)
    .where(and(eq(schema.characterStylings.characterId, charId), isNull(schema.characterStylings.deletedAt)))
  const nextOrder = existing.length ? Math.max(...existing.map(x => x.sortOrder || 0)) + 1 : 1
  const res = await db.insert(schema.characterStylings).values({
    dramaId: char.dramaId,
    characterId: charId,
    name,
    styling: String(body.styling || ''),
    finalPrompt: body.final_prompt || body.finalPrompt || null,
    sortOrder: Number.isFinite(Number(body.sort_order)) ? Number(body.sort_order) : nextOrder,
    createdAt: ts,
    updatedAt: ts,
  })
  const stylingId = getInsertId(res)
  const [row] = await db.select().from(schema.characterStylings).where(eq(schema.characterStylings.id, stylingId))
  return created(c, toSnakeCase(row))
})

// PUT /characters/:id/stylings/:stylingId — 编辑造型卡（名称、妆造、上传图片、最终提示词）
app.put('/:id/stylings/:stylingId', async (c) => {
  const charId = Number(c.req.param('id'))
  const stylingId = Number(c.req.param('stylingId'))
  if (!Number.isSafeInteger(charId) || !Number.isSafeInteger(stylingId)) return badRequest(c, '编号无效')
  const [card] = await db.select().from(schema.characterStylings)
    .where(and(eq(schema.characterStylings.id, stylingId), eq(schema.characterStylings.characterId, charId), isNull(schema.characterStylings.deletedAt)))
  if (!card) return notFound(c, '造型卡不存在')

  const body = await c.req.json()
  const updates: Record<string, any> = { updatedAt: now() }
  if ('name' in body) {
    const nextName = String(body.name || '').trim()
    if (!nextName) return badRequest(c, '造型名称不能为空')
    updates.name = nextName
  }
  let stylingChanged = false
  if ('styling' in body) {
    updates.styling = String(body.styling ?? '')
    stylingChanged = updates.styling !== (card.styling || '')
  }
  if ('image_url' in body || 'imageUrl' in body) updates.imageUrl = body.image_url ?? body.imageUrl ?? null
  if ('local_path' in body || 'localPath' in body) updates.localPath = body.local_path ?? body.localPath ?? null
  if ('sort_order' in body || 'sortOrder' in body) updates.sortOrder = Number(body.sort_order ?? body.sortOrder ?? 0)

  if (body.final_prompt !== undefined) updates.finalPrompt = body.final_prompt || null
  else if (body.finalPrompt !== undefined) updates.finalPrompt = body.finalPrompt || null
  else if (stylingChanged) updates.finalPrompt = null

  await db.update(schema.characterStylings).set(updates).where(eq(schema.characterStylings.id, stylingId))
  const [fresh] = await db.select().from(schema.characterStylings).where(eq(schema.characterStylings.id, stylingId))
  return success(c, toSnakeCase(fresh))
})

// DELETE /characters/:id/stylings/:stylingId — 软删除造型卡，并将已绑定该造型的分镜回退至角色默认造型
app.delete('/:id/stylings/:stylingId', async (c) => {
  const charId = Number(c.req.param('id'))
  const stylingId = Number(c.req.param('stylingId'))
  if (!Number.isSafeInteger(charId) || !Number.isSafeInteger(stylingId)) return badRequest(c, '编号无效')
  const [card] = await db.select().from(schema.characterStylings)
    .where(and(eq(schema.characterStylings.id, stylingId), eq(schema.characterStylings.characterId, charId), isNull(schema.characterStylings.deletedAt)))
  if (!card) return notFound(c, '造型卡不存在')

  await db.update(schema.characterStylings).set({ deletedAt: now(), updatedAt: now() }).where(eq(schema.characterStylings.id, stylingId))
  await db.update(schema.storyboardCharacters).set({ stylingId: null }).where(eq(schema.storyboardCharacters.stylingId, stylingId))
  return success(c)
})

// POST /characters/:id/stylings/:stylingId/generate-prompt — 生成造型卡三视图最终提示词
app.post('/:id/stylings/:stylingId/generate-prompt', async (c) => {
  const charId = Number(c.req.param('id'))
  const stylingId = Number(c.req.param('stylingId'))
  const body = await c.req.json()
  const [char] = await db.select().from(schema.characters)
    .where(and(eq(schema.characters.id, charId), isNull(schema.characters.deletedAt)))
  if (!char) return notFound(c, '角色不存在')
  const [card] = await db.select().from(schema.characterStylings)
    .where(and(eq(schema.characterStylings.id, stylingId), eq(schema.characterStylings.characterId, charId), isNull(schema.characterStylings.deletedAt)))
  if (!card) return notFound(c, '造型卡不存在')
  if (!body.episode_id) return badRequest(c, 'episode_id 必填')

  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, Number(body.episode_id)))
  if (!ep) return badRequest(c, '剧集不存在')

  logTaskStart('FinalPrompt', 'character-styling-generate', { characterId: charId, stylingId, episodeId: ep.id, force: !!body.force })
  const finalPrompt = await ensureCharacterStylingFinalPrompt(char, card, ep.id, !!body.force, {
    model: body.text_model,
    configId: body.text_config_id ?? undefined,
  })
  if (!finalPrompt) {
    logTaskError('FinalPrompt', 'character-styling-generate', { characterId: charId, stylingId, error: 'agent returned empty prompt' })
    return badRequest(c, '造型最终提示词生成失败，请重试')
  }
  logTaskSuccess('FinalPrompt', 'character-styling-generate', { characterId: charId, stylingId })
  return success(c, { final_prompt: finalPrompt })
})

// POST /characters/:id/stylings/:stylingId/generate-image — 生成造型卡三视图（若有主形象图自动垫图锁脸）
app.post('/:id/stylings/:stylingId/generate-image', async (c) => {
  const charId = Number(c.req.param('id'))
  const stylingId = Number(c.req.param('stylingId'))
  const body = await c.req.json()
  const [char] = await db.select().from(schema.characters)
    .where(and(eq(schema.characters.id, charId), isNull(schema.characters.deletedAt)))
  if (!char) return notFound(c, '角色不存在')
  const [card] = await db.select().from(schema.characterStylings)
    .where(and(eq(schema.characterStylings.id, stylingId), eq(schema.characterStylings.characterId, charId), isNull(schema.characterStylings.deletedAt)))
  if (!card) return notFound(c, '造型卡不存在')
  if (!body.episode_id) return badRequest(c, 'episode_id 必填')

  const [ep] = await db.select().from(schema.episodes).where(eq(schema.episodes.id, Number(body.episode_id)))
  if (!ep) return badRequest(c, '剧集不存在')

  const stylePrompt = await getDramaStylePrompt(char.dramaId)
  const finalPrompt = await ensureCharacterStylingFinalPrompt(char, card, ep.id, false, {
    model: body.text_model,
    configId: body.text_config_id ?? undefined,
  })
  const basePrompt = finalPrompt || characterStylingImagePrompt(char, card, stylePrompt)
  const hasBasePortrait = Boolean(char.imageUrl?.trim())
  const prompt = buildAnchoredStylingImagePrompt(basePrompt, hasBasePortrait)

  try {
    logTaskStart('CharacterStylingImage', 'generate', {
      characterId: charId,
      stylingId,
      episodeId: ep.id,
      dramaId: char.dramaId,
      anchoredToBasePortrait: hasBasePortrait,
    })
    const genId = await generateImage({
      characterId: charId,
      stylingId,
      dramaId: char.dramaId,
      prompt,
      referenceImages: hasBasePortrait ? [char.imageUrl!] : undefined,
      model: body.model,
      size: CHARACTER_IMAGE_SIZE,
      configId: body.config_id ?? ep.imageConfigId ?? undefined,
    })
    logTaskSuccess('CharacterStylingImage', 'generate', { characterId: charId, stylingId, generationId: genId })
    return success(c, { image_generation_id: genId, anchored_to_base_portrait: hasBasePortrait })
  } catch (err: any) {
    logTaskError('CharacterStylingImage', 'generate', { characterId: charId, stylingId, error: err.message })
    return badRequest(c, err.message)
  }
})

export default app
