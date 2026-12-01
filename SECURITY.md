# Security Policy (安全策略与公网部署指南)

## 1. 安全漏洞报告

如果你在 Huobao Drama 中发现了潜在的安全漏洞（如鉴权绕过、SSRF、任意文件读写、密钥泄露等），**请勿在公开的 GitHub Issues 中直接披露利用细节**。请通过项目维护者邮箱或 GitHub Security Advisories 私密提交报告，我们将尽快响应并发布修复版本。

---

## 2. 服务器与 Docker 公网部署安全基线

当你在云服务器或公网环境中部署 Huobao Drama（而非仅在本机运行 Electron 桌面版）时，强烈建议遵循以下安全配置：

1. **必须启用实例访问口令（`HUOBAO_ACCESS_TOKEN`）**
   - 在 `.env` 或容器环境变量中设置高强度随机口令：
     ```env
     HUOBAO_ACCESS_TOKEN=your-strong-random-token-at-least-24-chars
     ```
   - 开启后，所有 `/api/v1/*` 接口与 `/static/*` 媒体资源均受 `HttpOnly` 会话保护；同时后端会自动为发往上游视频模型的参考媒体链接附加限时 HMAC-SHA256 签名（`?exp=...&sig=...`），无需暴露全站。
2. **修改 Watchtower 更新令牌**
   - 使用 `docker-compose.yml` 部署时，务必将 `WATCHTOWER_TOKEN` 修改为高强度随机字符串，且不要将 Watchtower 的 `8080` 端口映射到公网。
3. **启用 HTTPS 反向代理**
   - 生产环境建议前置 Nginx / Caddy 并开启 TLS（HTTPS），避免访问口令与媒体内容在公网明文传输。
4. **谨慎放行内网探测**
   - 开启 `HUOBAO_ACCESS_TOKEN` 后，系统默认开启 SSRF 内网保护（拦截对 `127.0.0.1`、`10.0.0.0/8`、`172.16.0.0/12`、`192.168.0.0/16` 及云元数据 `169.254.169.254` 的连通性探测）。仅在你确需连接同一局域网内的自建 Ollama / vLLM 模型服务时，才显式设置 `ALLOW_PRIVATE_AI_HOST=true`。
