# Contributing to Huobao Drama (火宝短剧贡献指南)

感谢你对 **Huobao Drama** 的关注与贡献！本文档介绍项目的本地开发环境搭建、模块扩展规范（模型适配器、Mastra Agent 技能）以及提交 Pull Request 的标准流程。

---

## 1. 开发环境准备

- **Node.js**: `20+`（推荐 Node.js 22 LTS）
- **npm**: `9+`
- 无需额外安装 MySQL 或 FFmpeg（项目内置 `better-sqlite3` 单文件数据库与 `ffmpeg-static` / `ffprobe-static` 二进制）。

```bash
# 1. 安装依赖
cd backend && npm install
cd ../frontend && npm install

# 2. 启动后端开发服务 (http://localhost:5679)
cd ../backend && npm run dev

# 3. 另开终端启动前端开发服务 (http://localhost:3013)
cd frontend && npm run dev
```

---

## 2. 核心架构导览

| 目录 | 职责说明 |
| :--- | :--- |
| `backend/src/routes/` | Hono REST API 路由与 SSE 流式端点（挂载于 `/api/v1`） |
| `backend/src/agents/` | 4 个核心 Mastra Agent（剧本改写、资产提取、分镜拆解、提示词生成）及数据库工具 |
| `backend/src/services/adapters/` | 多厂商生图 / 生视频适配器（OpenAI、Gemini、火山 Seedance、MiniMax、阿里云百炼 Wan） |
| `backend/src/services/` | 核心领域服务：并发队列 (`task-queue.ts`)、任务生命周期 (`generation.ts`)、FFmpeg 归一化合成 (`ffmpeg-merge.ts`)、字幕 (`subtitle.ts`)、剪映草稿 (`jianying-export.ts`)、快照 (`snapshots.ts`)、存储 GC (`storage-gc.ts`)、S3 云中转 (`media-relay.ts`) |
| `backend/workspace/` | Agent 系统提示词 (`prompts/*.md`) 与技能规范 (`skills/**/SKILL.md`)，支持四语变体 |
| `frontend/app/` | Nuxt 3 SPA 前端（`pages/` 页面、`views/drama/` 核心工作台、`components/` 模块化组件、`composables/` 状态逻辑） |
| `desktop/` | Electron 跨平台桌面客户端（主进程、内置更新器、跨盘存储迁移、打包脚本） |

---

## 3. 如何扩展新的 AI 厂商适配器（Provider Adapter）

1. 在 `backend/src/services/adapters/` 下实现 `ImageProviderAdapter` 或 `VideoProviderAdapter` 接口（参考 `aliyun-wan-video.ts` 或 `openai-image.ts`）。
2. 在 `backend/src/services/adapters/registry.ts` 注册新实例。
3. 在 `backend/src/services/ai.ts` 的 `officialProviders` 列表中添加厂商标识，并在 `backend/src/routes/aiConfigs.ts` 的 `buildProbe` 中补充连通性探针。
4. 在 `backend/tests/` 下补充请求构造与轮询响应解析的单元测试。

---

## 4. 提交代码前自检清单

在提交 PR 前，请在仓库根目录执行以下命令并确保全部通过：

```bash
# 1. TypeScript 类型检查
npm run typecheck

# 2. 运行前后端自动化测试
npm test

# 3. 验证后端生产单包构建与前端静态生成
npm run bundle:backend
npm run build:frontend
```

### 代码风格约定
- **数据库迁移幂等**：任何对 `backend/src/db/schema.ts` 的表或字段新增，必须同步在 `backend/src/db/sqlite-schema.ts` 的 `initSqliteSchema` 中添加幂等建表或 `ALTER TABLE ... ADD COLUMN` 兼容逻辑，严禁破坏存量用户 SQLite 数据。
- **密钥与隐私保护**：日志输出（`task-logger.ts`）与 API 响应严禁包含明文 API Key、Secret Key、Base64 媒体字节或带签名的私有链接。
- **前端样式规范**：使用 `frontend/app/assets/studio.css` 定义的 CSS Variables 令牌，确保浅色（Light）与深色（Dark）双主题视觉一致。
