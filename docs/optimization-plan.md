# 火宝短剧（Huobao Drama）全面优化方案与实施文档

> **说明**：本方案基于代码库（v4.0.12）的实际架构与源码细节制定，遵循**零破坏性演进、桌面端与服务端双模兼容、SQLite 幂等迁移**三项核心原则，可作为后续版本迭代的研发设计蓝图。

---

## 一、 现状诊断与优化目标总览

通过对 `frontend/`、`backend/`、`desktop/` 及 Docker 部署链路的全面走查，当前项目已完成短剧生产核心闭环，但在**公网部署安全、长耗时 AI 交互体验、高并发防限流、超大型单文件可维护性、后期合成深度、以及磁盘回收与 CI 治理**六个方面存在明确的优化空间。

### 1.1 核心量化优化目标

| 维度 | 当前现状（Baseline） | 目标状态（Target） | 核心受益方 |
| :--- | :--- | :--- | :--- |
| **安全防护** | 接口零鉴权、`GET /ai-configs` 明文返回 API Key、探针存在 SSRF 风险 | 服务端可选口令鉴权 + 签名静态资源、API Key 全链路脱敏、内网 IP 拦截 | 服务器 / Docker 部署用户 |
| **AI 交互体验** | Agent 阻塞式同步等待（最长数分钟无进度，反代易 `504` 超时） | **SSE 流式推送**，实时反馈 Tool 执行步骤与批次进度，15s 心跳保活 | 全体创作者 |
| **批量任务稳定性** | `runBackground` 瞬时全量并发请求，批量生图/视频易触发上游 `429` | 按厂商/通道隔离**并发信号量队列**（`queued` 阶段）+ `429` 指数退避重试 | 批量抽卡与多镜生产场景 |
| **前端可维护性** | `episode.vue` 单文件 **6,264 行**，`settings.vue` **1,903 行** | 拆分为独立阶段子组件与领域 Composables，单文件控制在 **500 行以内** | 核心维护者与开源贡献者 |
| **短剧后期能力** | 裸 `ffmpeg -f concat`（异构视频易报错）、无字幕导出、无快照回滚 | 自动归一化规格/静音轨、**SRT/ASS 字幕导出与压制**、**导出剪映草稿**、历史快照 | 短剧后期精修创作者 |
| **存储与工程化** | 废弃媒体永久堆积、生产容器依赖 `tsx`、缺少 `npm test` 与 GitHub CI | 一键清理孤立媒体（Storage GC）、`esbuild` 生产单包、Workspace + 自动化 CI | 长期重度用户与开源社区 |

### 1.2 分阶段演进路线图

```mermaid
flowchart LR
    P0["P0: 安全加固与流控<br/>(鉴权 / Key脱敏 / 防SSRF / 上传限流)"] --> P1["P1: AI 流式与队列引擎<br/>(Agent SSE / 并发限流 / 云中转)"]
    P1 --> P2["P2: 架构解耦与契约统一<br/>(拆分6200行大组件 / Zod契约)"]
    P2 --> P3["P3: 短剧后期与资产保障<br/>(FFmpeg归一化 / 剪映草稿 / 快照 / GC)"]
    P3 --> P4["P4: 开源工程化与构建瘦身<br/>(esbuild服务端 / Workspaces / CI)"]
```

---

## 二、 阶段一（P0）：安全加固与公网部署防护

### 2.1 双模自适应访问鉴权与媒体签名

#### 问题定位
- 当前后端 `backend/src/index.ts` 所有 `/api/v1/*` 与 `/static/*` 完全公开。当用户部署在云服务器并配置 `PUBLIC_BASE_URL` 供上游视频模型拉取参考素材时，外部网络可直接读写数据库与本地文件。

#### 技术方案
1. **桌面端免感直通**：当检测到 `process.env.HUOBAO_DESKTOP === '1'` 时默认跳过口令校验（Electron 主进程仅绑定 `127.0.0.1` 随机端口）。
2. **服务端 Token / Cookie 鉴权**：
   - 新增环境变量 `HUOBAO_ACCESS_TOKEN`（或在设置页「安全」面板配置哈希存储于 `app_settings` 表）。
   - 新增中间件 `backend/src/middleware/auth.ts`：
     - 白名单路径：`GET /api/v1/health`、`POST /api/v1/auth/login`、前端静态入口资源。
     - 登录成功后下发 `HttpOnly; SameSite=Lax` 的 Session Cookie，使前端原有的 `<img src="/static/...">` 与 `<video src="/static/...">` **无需改造代码即可自动携带凭证加载**。
3. **外部上游拉取参考素材的临时签名（HMAC URL）**：
   - 针对 `backend/src/services/generation.ts` 中的 `resolvePublicMediaUrl`，当开启鉴权时，自动使用服务端随机密钥生成带有效期的签名链接：`/static/uploads/xxx.mp4?exp=1760003600&sig=<hmac_sha256>`。
   - `/static/*` 中间件支持「有效 Session Cookie **或** 合法未过期 `sig` 签名」双通道放行，兼顾内网安全与上游模型拉取。

### 2.2 AI 服务配置 API Key 全链路脱敏

#### 问题定位
- `backend/src/routes/aiConfigs.ts` 的 `withParsedFields` 将 `ai_service_configs.api_key` 明文返回给前端。

#### 技术方案
- 修改 `backend/src/routes/aiConfigs.ts`：
  - 新增脱敏工具函数 `maskApiKey(key: string)`：长度 `> 8` 时输出 `${key.slice(0, 3)}****${key.slice(-4)}`，否则输出 `****`，同时返回布尔字段 `has_api_key: Boolean(key)`，从响应对象中移除原始 `api_key`。
  - `PUT /api/v1/ai-configs/:id`：前端未修改密码框（不传 `api_key` 或传空字符串且未显式标记清空）时，保留数据库原 `api_key` 不覆盖。
  - `POST /api/v1/ai-configs/test`：支持接收可选 `id` 参数；当未传明文 `api_key` 但传入已有配置 `id` 时，服务端直接从数据库读取对应 `apiKey` 发起连通性探测。

### 2.3 连通性探针防 SSRF 与上传流式防护

#### 问题定位
- `backend/src/routes/aiConfigs.ts` 未限制探测目标 IP；`backend/src/routes/upload.ts` 中图片上传无限流、视频上传先全量进内存再判大小。

#### 技术方案
1. **SSRF 防护工具（`backend/src/utils/ssrf-guard.ts`）**：
   - 解析 `base_url` 的 Hostname 并通过 `dns.promises.lookup(hostname, { all: true })` 获取真实解析 IP。
   - 默认拦截环回与链路本地/私网地址（`127.0.0.0/8`、`169.254.0.0/16`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16`、`::1`、`fc00::/7`），并设置 `redirect: 'error'` 防止 `302` 跳转绕过。
   - 提供环境变量 `ALLOW_PRIVATE_AI_HOST=true` 供确需连接局域网 Ollama / vLLM 本地推理服务的用户显式放开。
2. **统一流式上传守卫（改造 `backend/src/routes/upload.ts`）**：
   - 为 `/image` 补充 `bodyLimit({ maxSize: 20 * 1024 * 1024 })`、扩展名白名单（`.png/.jpg/.jpeg/.webp`）及文件头 Magic Bytes 校验。
   - 为 `/video` 前置挂载 `bodyLimit({ maxSize: 50 * 1024 * 1024 + 64 * 1024 })`，在请求体超限时立即由 HTTP 层拒绝，避免 `file.arrayBuffer()` 耗尽堆内存。

---

## 三、 阶段二（P1）：AI Agent 流式改造与生成调度引擎升级

### 3.1 Mastra Agent SSE 流式传输方案

#### 问题定位
- `backend/src/routes/agent.ts` 使用 `await agent.generate(..., { maxSteps: 20 })`，分镜拆解分多批调用 `save_storyboards` 时耗时长达 60～180 秒，用户界面无中间进度且易被 Nginx 默认 `proxy_read_timeout 60s` 切断。
- `frontend/app/composables/useAgent.ts` 使用全局单一 `running` 布尔锁，任一集在改写剧本时无法操作其他集。

#### 交互时序设计

```mermaid
sequenceDiagram
    participant UI as 前端工作台 (useAgent)
    participant API as Hono 路由 (/agent/:type/stream)
    participant Agent as Mastra Agent
    participant DB as SQLite 数据库

    UI->>API: POST /api/v1/agent/storyboard_breaker/stream
    API-->>UI: HTTP 200 (Content-Type: text/event-stream)
    API->>Agent: agent.stream(messages, { maxSteps: 20, requestContext })
    loop 每 15s 保活心跳 / 工具调用流
        API-->>UI: event: ping
        Agent->>DB: ToolCall: read_storyboard_context
        API-->>UI: event: tool-call {"toolName": "read_storyboard_context"}
        Agent->>DB: ToolCall: save_storyboards (第 1~8 镜)
        API-->>UI: event: tool-result {"toolName": "save_storyboards", "saved": 8}
        UI->>UI: 增量刷新分镜列表 & 更新进度条
    end
    API-->>UI: event: done {"elapsedSeconds": "42.3"}
```

#### 具体实现步骤
1. **后端新增流式端点**（`backend/src/routes/agent.ts`）：
   - 使用 `hono/streaming` 的 `streamSSE(c, async (stream) => { ... })` 新增 `POST /api/v1/agent/:type/stream`（保留原 `/chat` 端点向下兼容）。
   - 启动 `15_000ms` 定时器发送 `stream.writeSSE({ event: 'ping', data: '' })`，并监听 `stream.onAbort` 联动 `AbortController` 及时终止上游大模型推理以节省 Token。
   - 遍历 `fullStream`：遇到 `tool-call` 与 `tool-result` 时向客户端推送工具名与结构化摘要（例如 `save_storyboards` 已落库镜号范围、`save_dedup_characters` 新增/复用角色数）。
2. **前端流式消费与细粒度并发锁**（`frontend/app/composables/useAgent.ts`）：
   - 将全局 `running` 改为按 `${episodeId}:${agentType}` 维度的响应式 `Map<string, AgentRunState>`，包含 `stepText`、`completedCount`、`abortController`（支持用户点击「中止生成」）。
   - 当收到 `save_storyboards` 或 `save_dedup_*` 的 `tool-result` 事件时，触发回调增量拉取列表，让用户直观看到分镜卡片一批批实时浮现。

### 3.2 多厂商分级并发队列与退避重试机制

#### 问题定位
- `backend/src/services/generation.ts` 在插入 `sys_task` 后立即调用 `runBackground` 并发执行 `processTask`，无并发上限；且 `backend/src/services/video-prompts.ts` 的批量提示词进度仅保存在进程内存中。

#### 技术方案
1. **构建通道级并发调度器（`backend/src/services/task-queue.ts`）**：
   - 按 `${serviceType}:${provider}:${configId}` 建立独立的内存优先级 FIFO 队列与活跃计数器。
   - 默认并发配额：`image` 默认 `4` 并发，`video` 默认 `2` 并发；允许用户在 `ai_service_configs.settings` JSON 中自定义 `max_concurrency`（范围 `1 ~ 20`）。
   - 任务创建时初始 `stage` 设为 `'queued'`，获得执行槽位后再切为 `'submitting'`。
2. **轮询节奏优化与 `429` 智能退避**：
   - 提交请求遇到 HTTP `429 Too Many Requests` 或网关并发超限错误码时，解析 `Retry-After` 响应头（无则按 `5s → 15s → 30s` 指数退避，最多 3 次），将 `stage` 置回 `'queued'` 延迟重试，避免整批任务直接标红失败。
   - 轮询策略从固定间隔改为阶梯间隔（例如视频前 30s 每 `5s` 一次以快速响应秒出模型，30s～3min 每 `10s` 一次，3min 后每 `15s` 一次），减少无效请求约 35%。
   - `resumeInterruptedTasks` 补充对 `stage === 'queued'` 未提交任务的安全重入队支持。
3. **批量视频提示词任务入库纳管**：
   - 将 `backend/src/services/video-prompts.ts` 纳入 `sys_task`（`type = 'video_prompt_batch'`，进度写 `params` JSON），统一在工作台右上角「任务抽屉」展示与恢复。

### 3.3 桌面端内网参考媒体中转适配器（解除 `PUBLIC_BASE_URL` 限制）

- 新增 `backend/src/services/media-relay.ts`，在设置页「存储位置」增加可选的**「云端临时中转（S3 / OSS / COS / R2）」**配置项：
  - 当本地运行未配置 `PUBLIC_BASE_URL` 且视频任务包含本地 `/static/` 参考音视频时，自动按文件 SHA-256 去重上传至用户配置的 S3 兼容桶（前缀 `huobao-relay/`，建议桶生命周期设为 1 天自动过期），签发 2 小时有效的预签名 GET URL 传给 Seedance / Wan 3.0，彻底打通桌面版全功能体验。

---

## 四、 阶段三（P2）：前端架构解耦与全栈契约统一

### 4.1 超大型单文件组件拆分方案

针对 `frontend/app/views/drama/episode.vue`（6,264 行），按「**顶层编排壳 + 阶段子视图 + 独立业务抽屉/弹窗 + 领域状态 Composable**」四层架构进行无损拆解：

```
frontend/app/
├── views/drama/
│   ├── episode.vue                        # 瘦身至 ~350 行：仅负责顶栏、左侧流水线导航与主阶段动态挂载
│   └── detail.vue                         # 瘦身至 ~300 行：拆出分集网格与项目素材库
├── components/episode/
│   ├── StudioTopbar.vue                   # 顶栏：模型选择器、分辨率档位、任务抽屉触发器
│   ├── StudioSidebar.vue                  # 左侧步骤栏与四段式进度跑马灯
│   ├── StageScriptPanel.vue               # 阶段 1：原文输入、AI 改写配置、分场剧本编辑器
│   ├── StageAssetsPanel.vue               # 阶段 2：角色/场景/道具卡片网格、批量生图、音色绑定
│   ├── AssetDetailModal.vue               # 角色/场景/道具编辑、参考图管理与单资产抽卡历史弹窗
│   ├── StageStoryboardPanel.vue           # 阶段 3：分镜列表、@/# 引用提示词编辑、单镜/批量生视频
│   ├── BatchVideoConfirmDialog.vue        # 批量生视频前确认弹窗（镜数/总时长/模型/分辨率预估）
│   ├── StageMergeExportPanel.vue          # 阶段 4：镜头勾选排序、悬停预览、FFmpeg 合成、字幕/剪映导出
│   └── EpisodeTaskDrawer.vue              # 右侧任务抽屉：生成队列、失败一键重试/免计费恢复、诊断复制
├── components/drama/
│   ├── EpisodeCardGrid.vue                # 分集列表卡片与创建弹窗
│   └── ProjectAssetLibrary.vue            # 项目级素材库筛选、预览与收藏
├── components/settings/
│   ├── SettingsGeneralTab.vue             # 内容语言、改写屏蔽词、主题外观
│   ├── SettingsAiServicesTab.vue          # 火宝快捷配置、厂商模板、模型优先级与连通性测试
│   ├── SettingsStylePresetsTab.vue        # 全局画风预设管理
│   ├── SettingsAgentsSkillsTab.vue        # Agent Prompt 与 SKILL.md 在线编辑器
│   ├── SettingsStorageTab.vue             # 磁盘占用分析、跨盘迁移、孤立文件 GC、云中转配置
│   └── SettingsAboutUpdateTab.vue         # 桌面端 Electron 更新 / 服务端 Watchtower 更新
└── composables/episode/
    ├── useEpisodeContext.ts               # provide/inject 核心上下文（drama, episode, chars, scenes, props, sbs）
    ├── useEpisodeModels.ts                # 文本/图片/视频模型与原生分辨率档位联动逻辑
    ├── useGenerationPoller.ts             # 集维度异步任务轮询、增量状态合并与恢复操作
    └── useStoryboardEditor.ts             # 分镜增删改、时长计算、@资产/#音色校验逻辑
```

> **重构原则**：先抽离无状态弹窗与 `settings/` 各 Tab，再抽离 `composables/episode/` 状态层，最后按阶段拆分 `Stage*Panel.vue`，每步均可通过现有测试与静态构建验证，不影响线上功能。

### 4.2 Monorepo Workspaces 与 Zod 契约统一

1. **启用 Workspace 编排**：在仓库根目录配置 `package.json` 的 `"workspaces": ["packages/*", "backend", "frontend", "desktop"]`（或迁移至 `pnpm-workspace.yaml`），消除多目录独立 `npm install` 的痛点。
2. **建立 `packages/shared` 共享契约包**：
   - 使用 `zod` 定义核心实体与请求入参 Schema（`CreateDramaSchema`、`GenerateVideoTaskSchema`、`UpdateAiConfigSchema` 等），前后端直接复用同一套 TypeScript 推导类型 `z.infer<typeof ...>`。
   - 后端引入 `@hono/zod-validator` 替代散落的手工参数校验，统一返回结构化的字段级中文错误提示。
   - 逐步收敛 `toSnakeCase` 动态转换，统一 API JSON 规范，彻底清理前端 `ep.episode_number || ep.episodeNumber` 双写历史包袱。

---

## 五、 阶段四（P3）：短剧后期能力深化与数据资产保障

### 5.1 FFmpeg 智能规格归一化与字幕/音轨合成

#### 问题定位
- `backend/src/services/ffmpeg-merge.ts` 直接使用 `-f concat` 拼接原始分镜 MP4。当某集混用了 Seedance（如 720p 24fps 带音轨）与 Wan/MiniMax（如不同宽高比、帧率或部分镜头关闭了音频生成导致无音频流）时，`concat` demuxer 会出现报错退出、后半段静音或画面拉伸花屏。

#### 技术方案
1. **拼接前流探测与自适应归一化（改造 `backend/src/services/ffmpeg-merge.ts`）**：
   - 使用 `ffprobe` 并行读取所有待拼接分镜的 `width`、`height`、`r_frame_rate`、`pix_fmt` 及是否存在 `codec_type === 'audio'` 流。
   - **快速通道（Fast Path）**：当所有片段分辨率、像素格式一致且均含音频流、且无需烧录硬字幕时，继续走高效的统一重编码 `concat`。
   - **兼容归一化通道（Normalized Filter Graph）**：当检测到分辨率/帧率不一致或部分片段缺失音轨时，按项目画幅（如 `16:9 → 1280x720` 或 `1920x1080`，`9:16 → 720x1280` 或 `1080x1920`）动态构建 `filter_complex`：
     - 视频流：`scale=W:H:force_original_aspect_ratio=decrease,pad=W:H:(ow-iw)/2:(oh-ih)/2:black,setsar=1,fps=30,format=yuv420p`
     - 音频流：有音轨片段执行 `aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo`；无音轨片段自动按该镜真实时长生成 `anullsrc=channel_layout=stereo:sample_rate=48000,atrim=0:DURATION` 静音流对齐，确保音画 100% 同步。
2. **台词字幕提取与导出（新增 `backend/src/services/subtitle.ts`）**：
   - 解析各分镜 `description` 中的 `角色名说：「台词」` 与 `旁白：内容`，结合每个分镜在成片中的起止时间戳（由 `ffprobe` 实测各镜头精确时长累加），自动生成整集标准 **`.srt`** 与带短剧居中描边样式的 **`.ass`** 字幕文件。
   - 在导出面板提供两个选项：**「下载独立 SRT/ASS 字幕」**与**「合成时烧录硬字幕」**。

### 5.2 导出剪映专业版草稿（JianyingPro Draft 导出器）

- **业务价值**：AI 短剧在实际发布前通常需要补转场特效、加热门卡点 BGM、微调气口或加剧名花字。直接导出剪映草稿可打通专业创作者的“最后一公里”。
- **实施方案（新增 `backend/src/services/jianying-export.ts` 与 `POST /api/v1/episodes/:id/export-jianying`）**：
  - 将本集已生成的分镜视频文件、绑定的角色/场景参考图（放入草稿素材箱备用）、以及按时间轴对齐的文本字幕轨（`texts` track）组装为剪映标准 `draft_content.json` 与 `draft_meta_info.json`（使用相对占位符路径或草稿内置 `Resources/` 目录）。
  - 流式打包为 `<剧名>_EP<集号>_剪映草稿.zip` 供浏览器下载（桌面版更支持通过 Electron IPC 直接一键写入本机剪映默认草稿目录 `~/Movies/JianyingPro/User Data/Projects/com.lveditor.draft/`）。

### 5.3 剧本与分镜版本快照（Snapshot & Rollback）

#### 数据库扩展（幂等追加至 `backend/src/db/sqlite-schema.ts` 与 `backend/src/db/schema.ts`）

```sql
CREATE TABLE IF NOT EXISTS episode_snapshots (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drama_id INTEGER NOT NULL,
  episode_id INTEGER NOT NULL,
  snapshot_type TEXT NOT NULL, -- 'script' | 'storyboards'
  label TEXT,                  -- 例如 'AI改写前自动备份' / '重拆整集分镜前自动备份' / '手动保存'
  payload TEXT NOT NULL,       -- JSON 序列化快照（scriptContent 或 storyboards+关联角色道具ID）
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_episode_snapshots_lookup
  ON episode_snapshots (episode_id, snapshot_type, id DESC);
```

- **触发时机**：
  1. `script-tools.ts` 中 `save_script` 覆盖非空旧剧本前自动写入一条 `'script'` 快照；
  2. `storyboard-tools.ts` 中 `save_storyboards` 带 `replace_existing: true` 清空旧分镜前自动将现有分镜完整打包写入一条 `'storyboards'` 快照；
  3. 每集每类自动保留最近 `10` 条快照（超出自动按 `id` 淘汰最旧记录），前端编辑器右上角提供「历史版本（可对比/一键回滚）」入口。

### 5.4 孤立媒体文件垃圾回收（Storage GC）

- **实施方案（新增 `backend/src/services/storage-gc.ts`）**：
  1. **全表活跃引用采集**：单次扫描收集 `dramas.thumbnail`、`episodes.{videoUrl,thumbnail}`、`characters.{imageUrl,voiceAudioUrl,referenceImages,localPath}`、`scenes.{imageUrl,localPath}`、`props.{imageUrl,referenceImages,localPath}`、`storyboards.{composedImage,firstFrameImage,lastFrameImage,referenceImages,videoUrl,subtitleUrl,composedVideoUrl}`、`video_merges.mergedUrl`、`assets.{url,thumbnailUrl,localPath}` 以及最近 7 天内（或用户可选保留历史抽卡记录开关）的 `sys_task.localPath`。
  2. **安全保护期**：创建时间在最近 **24 小时内**的文件一律跳过，确保绝不误删正在生成、上传或合并中的临时媒体。
  3. **关联清理**：回收某张原图或原视频时，同步清理对应的 `*_thumb.webp` 缩略图与 `*_poster.jpg` 封面帧。
  4. **两步交互**：设置页「存储位置」提供「扫描可清理缓存」按钮（返回孤立文件数与预计释放字节数）→ 用户确认后执行删除并刷新磁盘占用缓存。

---

## 六、 阶段五（P4）：开源工程化、构建瘦身与 CI 治理

### 6.1 服务端生产构建瘦身（统一 `esbuild` 产物，移除运行时 `tsx`）
- **现状问题**：`Dockerfile` 因后端源码混用无扩展名导入与 `.js` 扩展名导入，生产镜像被迫额外安装 `tsx` 并拷贝全量 `.ts` 源码运行。
- **优化方案**：
  - 将 `desktop/scripts/build-backend.mjs` 提炼为通用的 `backend/scripts/bundle.mjs`（产出 `backend/dist/server.mjs`，仅将 `better-sqlite3`、`sharp`、`ffmpeg-static`、`ffprobe-static` 设为 `external`）。
  - `Dockerfile` 构建阶段直接执行 `npm run bundle`，运行时阶段仅需拷贝 `dist/server.mjs` 与 4 个原生依赖包，用原生 `node dist/server.mjs` 启动——预计可缩减 Docker 镜像体积 **150MB+**，并将容器冷启动耗时降低 **60%** 以上。

### 6.2 自动化测试回归与 GitHub Actions CI
1. **统一测试脚本**：
   - 在 `backend/package.json` 与 `frontend/package.json` 中补齐 `"test": "tsx --test tests/*.test.*"` / `"test": "node --test tests/*.test.mjs"`。
   - 修复现存因架构演进残留的陈旧测试断言（如引用已删除 `mysql-schema.ts` 的结构测试）。
2. **新增 `.github/workflows/ci.yml`**：
   - 在每次 `push` / `pull_request` 时自动在 Ubuntu / macOS 矩阵运行：
     1. 后端 TypeScript 类型检查（`npm run typecheck`）与后端单测；
     2. 前端单测与静态站点生成校验（`npm run generate`）；
     3. 后端 `esbuild` 单包构建冒烟测试（启动并请求 `/api/v1/health` 验证 200）。

### 6.3 仓库卫生与开源社区规范
- 删除已废弃且零引用的 `configs/config.yaml` 与 `configs/config.example.yaml`。
- 新增根目录 `scripts/bump-version.mjs`，发布新版时一键同步根目录、`backend`、`frontend`、`desktop` 的 `package.json` 版本号。
- 修正多语言 `README*.md` 更新日志中关于 Docker 部署的矛盾表述，补充 `CONTRIBUTING.md`（开发环境搭建、Adapter 扩展指南、Skill 编写规范）与 `SECURITY.md`。

---

## 七、 实施优先级排期与风险控制清单

| 阶段 | 核心交付物 | 改动复杂度 | 兼容性与回滚策略 | 验收标准（DoD） |
| :--- | :--- | :---: | :--- | :--- |
| **P0 安全加固** | 访问口令中间件、API Key 脱敏、防 SSRF、上传流控 | 低～中 | 未设 `HUOBAO_ACCESS_TOKEN` 及桌面版行为 100% 保持现状 | 接口抓包无明文 `api_key`；探测 `127.0.0.1` 被拦截；超限文件被 `413` 瞬时拒绝 |
| **P1 流式与队列** | Agent SSE 端点、`task-queue.ts` 并发限流、提示词任务入库 | 中 | 保留原 `/agent/:type/chat` 端点；`sys_task` 仅扩展 `stage` 枚举值 | 拆解 20 镜分镜反代不超时且前端实时跳字；并发提交 20 任务按配额平稳排队无 `429` |
| **P2 架构解耦** | `episode.vue` / `settings.vue` 模块化拆分、`packages/shared` + Zod | 中～高 | 纯代码结构重构，URL 路由与 DB 表结构零变更，可按单组件逐个提交回滚 | `episode.vue` 降至 `<500` 行；全量单测、`nuxt generate` 与桌面打包通过 |
| **P3 后期深化** | FFmpeg 归一化、SRT/ASS 字幕、剪映草稿导出、版本快照、Storage GC | 中 | 新增 `episode_snapshots` 表幂等创建；FFmpeg 同规格片段自动走原快速通道 | 混用有无音轨/不同分辨率镜头拼接音画同步；剪映成功导入草稿包；GC 不误删 24h 内文件 |
| **P4 开源工程** | 服务端 `esbuild` 打包、GitHub Actions CI、死配置清理与版本同步 | 低 | Docker 数据卷 `/app/data` 路径与环境变量完全兼容现有 `docker-compose.yml` | PR 自动触发 CI 全绿；Docker 镜像脱离 `tsx` 用原生 `node` 正常启动并通过健康检查 |
