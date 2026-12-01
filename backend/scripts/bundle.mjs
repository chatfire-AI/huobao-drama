/**
 * 服务端生产单文件打包脚本 — backend/src/index.ts → backend/dist/entry/server.mjs
 *
 * 目录深度刻意保持在 backend/dist/entry/（距仓库根 3 级），与源码 src/utils、src/db、src/agents
 * 的相对层级完全一致，确保无环境变量裸跑时 DATA_ROOT / SQLITE_PATH / WORKSPACE_DIR 自动锚定仓库根。
 */
import { build } from 'esbuild'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const outfile = path.resolve(__dirname, '../dist/entry/server.mjs')
fs.mkdirSync(path.dirname(outfile), { recursive: true })

await build({
  entryPoints: [path.resolve(__dirname, '../src/index.ts')],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  sourcemap: true,
  external: ['sharp', 'better-sqlite3', 'ffmpeg-static', 'ffprobe-static'],
  banner: {
    js: [
      `import { createRequire as __hbCreateRequire } from 'module'`,
      `import __hbPath from 'path'`,
      `import { fileURLToPath as __hbFileURLToPath } from 'url'`,
      `const require = __hbCreateRequire(import.meta.url)`,
      `var __filename = __hbFileURLToPath(import.meta.url)`,
      `var __dirname = __hbPath.dirname(__filename)`,
    ].join('\n'),
  },
  logLevel: 'info',
})
