# 别卷反馈中继部署指南

纯 Cloudflare Worker / Pages Function + Resend 中继，用于把应用内反馈直接发送到开发者邮箱的专属文件夹，提交者无需 GitHub 账号。客户端默认向 `https://ssk-shandm.pages.dev/api/biejuan-feedback` 提交，仅在显式将 `VITE_FEEDBACK_ENDPOINT` 设为空字符串时降级为 GitHub 预填与复制文本。

## 1. 注册 Resend 并获取 API Key

注册 Resend 账号，创建 API Key（免费额度足够个人反馈量）。记下该 Key，只保存在服务端环境变量中。

## 2. 在 Cloudflare 部署（二选一）并配置 KV 与环境变量

### 方案 A：独立 Worker

1. 将本目录 `core.mjs`、`worker.mjs`、`wrangler.toml.example` 放到同一目录，复制为 `wrangler.toml` 并填写 KV 命名空间 id。
2. 执行 `wrangler kv namespace create FEEDBACK_KV` 创建 KV 并回填 id。
3. 配置环境变量与 Secret：

```bash
wrangler secret put RESEND_API_KEY
wrangler secret put FEEDBACK_TO      # 开发者收件邮箱，仅存服务端
wrangler secret put CHALLENGE_SECRET # 任意随机长字符串
```

4. `wrangler deploy` 后得到形如 `https://biejuan-feedback.<子域>.workers.dev/api/...` 或自定义域名的地址。

### 方案 B：挂到现有 Pages 站点（如 `ssk-shandm.pages.dev`）

1. 在站点仓库创建 `functions/api/biejuan-feedback.js`，内容复制自本目录 `pages-function.mjs`；将 `core.mjs` 放到 `functions/lib/core.mjs`，导入路径保持 `../lib/core.mjs`。
2. 在 Pages 项目设置中绑定 KV 命名空间，变量名 `FEEDBACK_KV`。
3. 在同一项目的环境变量中添加 `RESEND_API_KEY`、`FEEDBACK_TO`、`CHALLENGE_SECRET`（建议标记为加密）。
4. 重新部署站点，接口地址为 `https://<你的域名>/api/biejuan-feedback`。
5. 若站点存在 `public/_routes.json`，需将 `"/api/biejuan-feedback"` 加入 `include`，并将核心文件放在 `lib/` 下，避免暴露多余路由。

可选变量：`ALLOWED_ORIGINS`（默认 `*`）、`POW_DIFFICULTY`（默认 `4`）、`FEEDBACK_FROM`（默认 `onboarding@resend.dev`）。

## 3. 配置 QQ 邮箱收信规则与客户端地址

1. 在 QQ 邮箱设置「收信规则」：条件为「主题包含 `[别卷反馈]`」，执行「移动到 `别卷反馈` 文件夹」。
2. 客户端默认使用 `https://ssk-shandm.pages.dev/api/biejuan-feedback`，重新构建后「设置 → 新手教程」会展示「提交反馈」按钮；如需指向其它地址可设置 `VITE_FEEDBACK_ENDPOINT=https://<你的反馈接口地址>`，显式设为空字符串时界面降级为 GitHub 预填与复制反馈内容。

## 防护说明

- 请求体 ≤ 12 KB；标题 4~80 字、描述 10~2000 字、诊断日志 ≤ 3200 字、外链 ≤ 2 条。
- Challenge 带 HMAC 签名与 5 分钟有效期，PoW 校验通过后写入 KV 防重放。
- 单 IP：10 分钟 1 条、24 小时 3 条；全站：每小时 10 条、每日（UTC）30 条；相同内容 1 小时内去重。
- 邮件主题固定前缀 `[别卷反馈][分类]`，正文与 HTML 均做转义，不包含任何客户端密钥。
