#!/bin/sh
# 容器入口：workspace 模板 copy-once 到数据卷（与桌面版 userData 同一语义），然后以原生 Node 启动生产 Bundle
set -e

if [ ! -e /app/data/workspace/.template-version ]; then
  mkdir -p /app/data/workspace
  cp -a /app/workspace-template/. /app/data/workspace/
  touch /app/data/workspace/.template-version
fi

cd /app/backend
if [ -f dist/entry/server.mjs ]; then
  exec node dist/entry/server.mjs
fi
exec node_modules/.bin/tsx src/index.ts
