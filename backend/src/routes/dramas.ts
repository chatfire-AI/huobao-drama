import { Hono } from 'hono'
import { and, eq, inArray, isNull, desc } from 'drizzle-orm'
import { db, getInsertId, schema } from '../db/index.js'
import { success, badRequest, notFound, created, now } from '../utils/response.js'
import { toSnakeCase, toSnakeCaseArray } from '../utils/transform.js'
import { serializeCharactersWithStylings } from '../services/character-stylings.js'

const app = new Hono()

// GET /dramas - List dramas
app.get('/', async (c) => {
  const page = Number(c.req.query('page') || 1)
  const pageSize = Number(c.req.query('page_size') || 20)
  const status = c.req.query('status')
  const keyword = c.req.query('keyword')

  const allRows = await db.select().from(schema.dramas)
    .where(isNull(schema.dramas.deletedAt))
    .orderBy(desc(schema.dramas.updatedAt))
  let filtered = allRows

  if (status) filtered = filtered.filter(d => d.status === status)
  if (keyword) filtered = filtered.filter(d => d.title.includes(keyword))

  const total = filtered.length
  const items = filtered.slice((page - 1) * pageSize, page * pageSize)

  // 批量聚合当前页剧目的轻量集/角色/场景摘要（3 次 IN 查询替代 4*N 次 N+1，并省略剧本大正文与软删除记录）
  const dramaIds = items.map(d => d.id)
  const epsByDrama = new Map<number, any[]>()
  const charsByDrama = new Map<number, any[]>()
  const scenesByDrama = new Map<number, any[]>()

  if (dramaIds.length) {
    const [allEps, allChars, allScns] = await Promise.all([
      db.select({
        id: schema.episodes.id,
        dramaId: schema.episodes.dramaId,
        episodeNumber: schema.episodes.episodeNumber,
        title: schema.episodes.title,
        duration: schema.episodes.duration,
        status: schema.episodes.status,
        videoUrl: schema.episodes.videoUrl,
        thumbnail: schema.episodes.thumbnail,
      }).from(schema.episodes)
        .where(and(inArray(schema.episodes.dramaId, dramaIds), isNull(schema.episodes.deletedAt))),
      db.select({
        id: schema.characters.id,
        dramaId: schema.characters.dramaId,
        name: schema.characters.name,
        imageUrl: schema.characters.imageUrl,
        localPath: schema.characters.localPath,
      }).from(schema.characters)
        .where(and(inArray(schema.characters.dramaId, dramaIds), isNull(schema.characters.deletedAt))),
      db.select({
        id: schema.scenes.id,
        dramaId: schema.scenes.dramaId,
        location: schema.scenes.location,
        time: schema.scenes.time,
        imageUrl: schema.scenes.imageUrl,
        localPath: schema.scenes.localPath,
      }).from(schema.scenes)
        .where(and(inArray(schema.scenes.dramaId, dramaIds), isNull(schema.scenes.deletedAt))),
    ])

    for (const ep of allEps) {
      const list = epsByDrama.get(ep.dramaId) || []
      list.push(toSnakeCase(ep))
      epsByDrama.set(ep.dramaId, list)
    }
    for (const ch of allChars) {
      const list = charsByDrama.get(ch.dramaId) || []
      list.push(toSnakeCase(ch))
      charsByDrama.set(ch.dramaId, list)
    }
    for (const sc of allScns) {
      const list = scenesByDrama.get(sc.dramaId) || []
      list.push(toSnakeCase(sc))
      scenesByDrama.set(sc.dramaId, list)
    }
  }

  const enriched = items.map((drama) => {
    const eps = epsByDrama.get(drama.id) || []
    const chars = charsByDrama.get(drama.id) || []
    const scns = scenesByDrama.get(drama.id) || []
    return {
      ...toSnakeCase(drama),
      tags: drama.tags ? JSON.parse(drama.tags) : [],
      total_episodes: eps.length,
      episodes: eps,
      characters: chars,
      scenes: scns,
    }
  })

  return success(c, {
    items: enriched,
    pagination: { page, page_size: pageSize, total, total_pages: Math.ceil(total / pageSize) },
  })
})

// POST /dramas - Create drama
app.post('/', async (c) => {
  const body = await c.req.json()
  const ts = now()
  const res = await db.insert(schema.dramas).values({
    title: body.title,
    description: body.description,
    genre: body.genre,
    style: body.style,
    aspectRatio: body.aspect_ratio || '16:9',
    tags: body.tags ? JSON.stringify(body.tags) : null,
    metadata: body.metadata,
    status: 'draft',
    createdAt: ts,
    updatedAt: ts,
  })

  const [result] = await db.select().from(schema.dramas)
    .where(eq(schema.dramas.id, getInsertId(res)))

  // 不再预建集 — 用户通过「添加集」流程创建（该流程会锁定图片/视频生成配置）
  return created(c, toSnakeCase(result))
})


// GET /dramas/stats — must be before /:id
app.get('/stats', async (c) => {
  const all = await db.select().from(schema.dramas).where(isNull(schema.dramas.deletedAt))
  const byStatus = Object.entries(
    all.reduce((acc, d) => {
      acc[d.status || 'draft'] = (acc[d.status || 'draft'] || 0) + 1
      return acc
    }, {} as Record<string, number>)
  ).map(([status, count]) => ({ status, count }))
  return success(c, { total: all.length, by_status: byStatus })
})

// GET /dramas/:id - Get drama detail
app.get('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const [drama] = await db.select().from(schema.dramas).where(eq(schema.dramas.id, id))
  if (!drama) return notFound(c, '剧本不存在')

  const eps = await db.select().from(schema.episodes)
    .where(and(eq(schema.episodes.dramaId, id), isNull(schema.episodes.deletedAt)))
  const chars = await db.select().from(schema.characters)
    .where(and(eq(schema.characters.dramaId, id), isNull(schema.characters.deletedAt)))
  const scns = await db.select().from(schema.scenes)
    .where(and(eq(schema.scenes.dramaId, id), isNull(schema.scenes.deletedAt)))
  const prps = await db.select().from(schema.props)
    .where(and(eq(schema.props.dramaId, id), isNull(schema.props.deletedAt)))

  return success(c, {
    ...toSnakeCase(drama),
    tags: drama.tags ? JSON.parse(drama.tags) : [],
    episodes: toSnakeCaseArray(eps),
    characters: await serializeCharactersWithStylings(chars),
    scenes: toSnakeCaseArray(scns),
    props: toSnakeCaseArray(prps),
  })
})

// PUT /dramas/:id - Update drama
app.put('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  const body = await c.req.json()
  const updates: Record<string, any> = { updatedAt: now() }
  if (body.title !== undefined) updates.title = body.title
  if (body.description !== undefined) updates.description = body.description
  if (body.genre !== undefined) updates.genre = body.genre
  if (body.style !== undefined) updates.style = body.style
  if (body.aspect_ratio !== undefined) updates.aspectRatio = body.aspect_ratio
  if (body.status !== undefined) updates.status = body.status
  if (body.tags !== undefined) updates.tags = JSON.stringify(body.tags)
  if (body.metadata !== undefined) updates.metadata = body.metadata
  await db.update(schema.dramas).set(updates).where(eq(schema.dramas.id, id))
  return success(c)
})

// DELETE /dramas/:id - Soft delete
app.delete('/:id', async (c) => {
  const id = Number(c.req.param('id'))
  await db.update(schema.dramas).set({ deletedAt: now() }).where(eq(schema.dramas.id, id))
  return success(c)
})

// PUT /dramas/:id/characters - Save characters
app.put('/:id/characters', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const body = await c.req.json()
  const chars = body.characters || []
  const ts = now()

  for (const char of chars) {
    if (char.id) {
      await db.update(schema.characters).set({ ...char, updatedAt: ts }).where(eq(schema.characters.id, char.id))
    } else {
      await db.insert(schema.characters).values({ ...char, dramaId, createdAt: ts, updatedAt: ts })
    }
  }
  return success(c)
})

// PUT /dramas/:id/episodes - Save episodes
app.put('/:id/episodes', async (c) => {
  const dramaId = Number(c.req.param('id'))
  const body = await c.req.json()
  const episodes = body.episodes || []
  const ts = now()

  for (const ep of episodes) {
    if (ep.id) {
      await db.update(schema.episodes).set({ ...ep, updatedAt: ts }).where(eq(schema.episodes.id, ep.id))
    } else {
      await db.insert(schema.episodes).values({
        ...ep,
        dramaId,
        episodeNumber: ep.episode_number || ep.episodeNumber || 1,
        title: ep.title || '未命名',
        createdAt: ts,
        updatedAt: ts,
      })
    }
  }
  return success(c)
})

export default app
