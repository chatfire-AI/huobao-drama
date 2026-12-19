import 'dotenv/config'
import { configureGlobalHttpDispatcher } from './utils/http-client.js'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import path from 'path'
import { fileURLToPath } from 'url'

import dramas from './routes/dramas.js'
import episodes from './routes/episodes.js'
import storyboards from './routes/storyboards.js'
import scenes from './routes/scenes.js'
import characters from './routes/characters.js'
import tasks from './routes/tasks.js'
import upload from './routes/upload.js'
import aiConfigs, { aiProviders } from './routes/aiConfigs.js'
import stylePresets from './routes/stylePresets.js'
import prompts from './routes/prompts.js'
import agent from './routes/agent.js'
import merge from './routes/merge.js'
import skills from './routes/skills.js'
import props from './routes/props.js'
import settings from './routes/settings.js'
import storage from './routes/storage.js'
import serverUpdate from './routes/serverUpdate.js'
import auth from './routes/auth.js'
import { apiAuthMiddleware, staticAuthMiddleware } from './middleware/auth.js'
import { requestLogger, errorHandler } from './middleware/logger.js'
import { mountFrontend } from './middleware/frontend.js'
import { resumeInterruptedTasks } from './services/generation.js'
import { warmupFiremuxCatalog } from './services/firemux-pricing.js'
import { db, schema } from './db/index.js'
import { DATA_ROOT } from './utils/paths.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 兼容 tsx src/index.ts（上两级）与 node dist/entry/server.mjs（上三级）两种运行深度
const candidateTwoUp = path.resolve(__dirname, '../..')
const projectRoot = path.basename(candidateTwoUp) === 'backend'
  ? path.resolve(__dirname, '../../..')
  : candidateTwoUp

const httpCfg = configureGlobalHttpDispatcher()
console.log(`🌐 HTTP dispatcher ready (connectTimeout=${httpCfg.connectTimeoutMs}ms, headersTimeout=${httpCfg.headersTimeoutMs}ms, proxy=${httpCfg.proxyEnabled ? 'env' : 'direct'})`)

const app = new Hono()

// Middleware
app.use('*', cors({
  origin: ['http://localhost:3013', 'http://localhost:5679'],
  credentials: true,
}))
app.use('*', requestLogger)
app.use('*', errorHandler)

// Health check（version 供部署巡检/更新检查核对当前运行版本）
app.get('/api/v1/health', (c) => c.json({
  status: 'ok',
  version: process.env.HUOBAO_VERSION || undefined,
  timestamp: new Date().toISOString(),
}))

// API routes
const api = new Hono()
api.use('*', apiAuthMiddleware)
api.route('/auth', auth)
api.route('/dramas', dramas)
api.route('/episodes', episodes)
api.route('/storyboards', storyboards)
api.route('/scenes', scenes)
api.route('/characters', characters)
api.route('/tasks', tasks)
api.route('/upload', upload)
api.route('/ai-configs', aiConfigs)
api.route('/ai-providers', aiProviders)
api.route('/style-presets', stylePresets)
api.route('/prompts', prompts)
api.route('/agent', agent)
api.route('/merge', merge)
api.route('/skills', skills)
api.route('/props', props)
api.route('/storage', storage)
api.route('/settings', settings)
api.route('/server-update', serverUpdate)

app.route('/api/v1', api)

// Serve static files (storage)
// 生成的图片/视频按 uuid 命名、内容不变，标记为 immutable 让浏览器长缓存
app.use('/static/*', staticAuthMiddleware)
app.use('/static/*', async (c, next) => {
  await next()
  if (c.res.ok) c.header('Cache-Control', 'public, max-age=31536000, immutable')
})
app.use('/static/*', serveStatic({ root: DATA_ROOT }))

// Serve frontend (production build) — 桌面版由主进程注入 FRONTEND_DIST（resources/frontend）
const distPath = process.env.FRONTEND_DIST || path.join(projectRoot, 'frontend', 'dist')
mountFrontend(app, distPath, path.join(projectRoot, 'tmp/frontend-previous'))

const port = Number(process.env.PORT || 5679)
console.log(`🚀 Huobao Drama TS server on http://localhost:${port}`)

await resumeInterruptedTasks()

const server = serve({ fetch: app.fetch, port })
// Node.js http.Server 默认 requestTimeout = 300s，会强断超长 SSE 流（如长剧本多批分镜拆分）
if ('requestTimeout' in server) {
  ;(server as { requestTimeout: number }).requestTimeout = 0
}
// 后台预热已启用 Firemux 渠道的价格缓存（不阻塞启动）
void db.select({ baseUrl: schema.aiServiceConfigs.baseUrl, isActive: schema.aiServiceConfigs.isActive })
  .from(schema.aiServiceConfigs)
  .then(rows => warmupFiremuxCatalog(rows.filter(r => r.isActive).map(r => r.baseUrl)))
  .catch(() => {})
