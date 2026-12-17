# 训记只读 MCP

自托管的只读[训记](https://xunjiapp.cn) MCP 服务，跑在 Cloudflare Workers 上（Streamable HTTP）。可选地把训练、饮食和身体数据同步到 D1，生成日报 / 周报 / 月报，并单独部署一个 Cloudflare Pages 看板。

这不是训记官方服务。Worker 只保存部署者自己的 API Key，读取前还要过一道主人口令。没有写入工具。

## 功能

- 四个只读 MCP 工具：`get_workouts`、`get_exercise_history`、`get_diet`、`get_body`。
- OAuth 2.1（授权码 + PKCE）加上主人口令。ChatGPT、Claude、Cursor 等支持 Streamable HTTP 的客户端可以连接。
- D1（`xunji-data`）按小时同步，并生成日报、周报、月报。Worker 自带 `/reports`。
- 可选的 `pages/` 看板：今日、训练、饮食、身体、报告。只读已经同步的副本。

## 快速部署

```bash
npm install
cp wrangler.example.jsonc wrangler.jsonc
npx wrangler kv namespace create OAUTH_KV
npx wrangler d1 create xunji-data
```

编辑 gitignore 掉的 `wrangler.jsonc`：填上账号 ID、上一步的 KV id 和 D1 `database_id`。`MCP_RESOURCE` 设为 `https://<your-worker-domain>/mcp`，`AUTH_ISSUER` 设为 `https://<your-worker-domain>`。用自定义域名时，取消文件末尾 `routes` 的注释并改成自己的域名。

```bash
npx wrangler d1 migrations apply xunji-data --remote
npx wrangler secret put OWNER_PASSPHRASE
npx wrangler secret put XUNJI_TRAIN_API_KEY
npx wrangler secret put XUNJI_FOOD_API_KEY
npx wrangler secret put XUNJI_BODY_API_KEY
npx wrangler deploy
```

口令至少 8 个字符。三个 Key 在训记 App「我的 → 数据导入和导出」里申请，只填原始值，不要加 `Bearer `。

Pages 看板可选。Cloudflare Pages 的构建设置：根目录 `pages`，构建命令 `npm run build`，输出目录 `dist`，环境变量 `VITE_API_BASE_URL` 设为 `https://<your-worker-domain>`。在 Worker 的 `vars` 里把 Pages 的精确来源写入 `PAGES_ALLOWED_ORIGINS`（例如 `https://<your-pages-domain>`），然后重新部署。可以在 Pages 前面加 Cloudflare Access，这样解锁页也不会公开。

## 接入客户端

在客户端里添加远程 MCP，地址填 `https://<your-worker-domain>/mcp`，认证走 OAuth。这个地址必须和 `MCP_RESOURCE` 完全一致。授权页输入同一口令。

## 许可

本仓库以 [MIT](LICENSE) 许可发布。
