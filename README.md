# 训记只读 MCP

把个人[训记](https://xunjiapp.cn)账号里的训练、饮食和身体数据，以只读 MCP 工具暴露给 ChatGPT（自定义连接器 / App）。Claude、Cursor 以及其他支持 Streamable HTTP 和 OAuth 2.1 的客户端也可以连接。

这不是训记官方服务。服务端只保存部署者自己的训记 API Key，登录时还要再过一道主人口令，避免别人拿着公开的 Worker 地址去用这些 Key。

没有写入工具，也没有训练模板、官方计划或食物搜索。

## 工具

| 工具 | 作用 |
| --- | --- |
| `get_workouts` | 按日期范围读取训练。每次最多 7 天；训记按「每个训练日」单独请求。轻量读取同一天 15 秒一次，`include_full_data: true`（RPE、备注、心率摘要）30 秒一次。 |
| `get_exercise_history` | 按动作名（子串、不区分大小写）汇总完成组，并给出最大重量和 Epley 估算 1RM。单位缺省按千克，磅会换算。 |
| `get_diet` | 按日期范围读取饮食，返回每餐明细和每日热量 / 蛋白质 / 脂肪 / 碳水。窗口是上海时区的过去一年到未来三个月，单次最多 31 天。 |
| `get_body` | 按日期范围读取身体指标，并在结果里带上体重的首尾差值、最小、最大。腰围字段沿用上游拼写 `weist`。 |

四个工具的注解都是 `readOnlyHint: true`。

接口形状来自训记 App 导出的 Open API 说明（训练 `POST https://trains.xunjiapp.cn/api_trains_for_llm_v2`，饮食 `POST https://eatings.xunjiapp.cn/open/food/query_gzip`，身体 `POST https://api.xunjiapp.cn/open/body/query_gzip`）。本仓库没有收录那份说明原文。

## 为什么没有 D1

训练接口按天读取，饮食和身体接口本身就接受日期范围。单次工具调用把训练限制在 7 天以内，不需要本地索引。D1 只在「反复扫描多年历史、还要后台补齐缓存」时才值得加，那会多一个数据库和一套同步任务。这里不加。

OAuth 状态放在 KV，这是 `@cloudflare/workers-oauth-provider` 的要求。登录失败计数也写在同一个命名空间，键前缀是 `xunji:login-fail:`，和授权服务器自己的 `grant:` / `client:` / `token:` 键分开。

## 架构

一个 Worker 同时做授权服务器和资源服务器（`OAuthProvider`）。MCP 用 Agents SDK 的 `createMcpHandler`（无状态 Streamable HTTP，路径 `/mcp`）。`McpAgent` 已不作为新服务的做法。

ChatGPT 自定义连接器需要、并且这里已经具备的部分：

- `POST /mcp`，Streamable HTTP
- OAuth 2.1 授权码 + PKCE（`S256`）
- `GET /.well-known/oauth-authorization-server`
- `GET /.well-known/oauth-protected-resource`，以及带路径的 `/.well-known/oauth-protected-resource/mcp`（资源标识是 `/mcp` 时，规范要求的是后者；根路径会返回同一份文档）
- 动态客户端注册：`POST /oauth/register`
- 未授权请求返回 `401`，`WWW-Authenticate` 带 `resource_metadata`
- 元数据声明 `authorization_response_iss_parameter_supported: true`，授权响应（含错误）带 `iss`
- 同时打开 Client ID Metadata Documents，供选择 CIMD 的客户端使用。这需要兼容性标志 `global_fetch_strictly_public`

授权页会展示客户端名称、范围，以及令牌将发往的主机。通过后只签发 `mcp:read`（以及客户端同时申请的 `offline_access`，用于刷新令牌）。口令用 SHA-256 后再做常量时间比较，不写进日志，也不会放进 token 的 `props`。同一 IP 连续 8 次失败后锁定 15 分钟。

## Worker 密钥

只通过 `wrangler secret put` 或本地 `.dev.vars` 提供。不要写进 `wrangler.jsonc`。

| 名称 | 用途 |
| --- | --- |
| `OWNER_PASSPHRASE` | 授权页口令。至少 8 个字符。知道它的人可以读取这组训记数据。 |
| `XUNJI_TRAIN_API_KEY` | 训记训练数据 Key。只填原始值，不要加 `Bearer `。 |
| `XUNJI_FOOD_API_KEY` | 训记饮食数据 Key。 |
| `XUNJI_BODY_API_KEY` | 训记身体数据 Key。 |

三个 Key 在训记 App 里申请：**我的 → 数据导入和导出**。三个区域各一把，不能混用。某个 Key 没配时，对应工具会返回明确错误，不会去请求训记。

## 绑定和普通变量

| 名称 | 类型 | 作用 |
| --- | --- | --- |
| `OAUTH_KV` | KV namespace | OAuth 客户端、授权码、令牌，以及登录失败计数 |

| 变量 | 作用 |
| --- | --- |
| `MCP_RESOURCE` | 客户端连接的完整 URL，必须是 `https://<主机>/mcp`（本地是 `http://127.0.0.1:8787/mcp`）。令牌绑定在这个值上，差一个斜杠都会失败。 |
| `AUTH_ISSUER` | 授权服务器的 origin，没有路径。生产环境和 `MCP_RESOURCE` 同源。 |

没有 D1 绑定。

## 部署

```bash
npm install
cp wrangler.example.jsonc wrangler.jsonc
cp .dev.vars.example .dev.vars
```

编辑 gitignore 掉的 `wrangler.jsonc`：

1. `account_id` 换成你的 Cloudflare 账号 ID。
2. 创建 KV 并把返回的 id 填进 `OAUTH_KV`：

   ```bash
   npx wrangler kv namespace create OAUTH_KV
   ```

3. `MCP_RESOURCE` 和 `AUTH_ISSUER` 换成将要部署的主机。`*.workers.dev` 或自定义域名都可以。自定义域名时取消文件末尾 `routes` 注释并改掉域名。
4. 写入密钥：

   ```bash
   npx wrangler secret put OWNER_PASSPHRASE
   npx wrangler secret put XUNJI_TRAIN_API_KEY
   npx wrangler secret put XUNJI_FOOD_API_KEY
   npx wrangler secret put XUNJI_BODY_API_KEY
   ```

5. `npx wrangler deploy`

部署完成后用浏览器打开 Worker 的首页，确认能看到说明。再用下面的「接到 ChatGPT」一节。

本地开发时，`.dev.vars` 里的 `MCP_RESOURCE` / `AUTH_ISSUER` 会覆盖 `wrangler.jsonc`。先把 `account_id` 留空或删掉也可以跑 `npx wrangler dev --port 8787 --ip 127.0.0.1`；KV id 在本地可以是占位符，Wrangler 会用本地模拟。

## 接到 ChatGPT

ChatGPT 的自定义 MCP 连接器（Business / Enterprise / Edu 的插件或应用设置，以及开放了自定义连接器的账号）需要一个公网 HTTPS 地址。

1. 在连接器里新增自定义 MCP 服务器。
2. URL 填 `https://<主机>/mcp`。必须和 `MCP_RESOURCE` 完全一致。
3. 认证选 OAuth。不要填静态客户端密钥；这个服务器用动态客户端注册，也接受 Client ID Metadata Documents。
4. 保存后 ChatGPT 会读取 `/.well-known/oauth-protected-resource`（或 `WWW-Authenticate` 里的 `resource_metadata`），再读取授权服务器元数据，注册客户端，然后打开授权页。
5. 在授权页输入 `OWNER_PASSPHRASE` 并允许。范围只有读取。
6. 回到对话，让它读取某一天的训练、一段饮食或体重变化。没有对应 Key 时，工具会说明要配置哪一个密钥。

如果授权服务器元数据里的 issuer 和受保护资源元数据里的 `authorization_servers` 不一致，或者 `MCP_RESOURCE` 和连接器里填的 URL 不一致，ChatGPT 会拒绝授权。改变量后需要重新部署。

Claude 和 Cursor 添加远程 MCP 时同样填写 `https://<主机>/mcp`，走 OAuth，在弹出的页面输入同一口令。Cursor 的私有 scheme 回调已经允许。

## 本地验证 OAuth

另开一个终端，Worker 已经在 `127.0.0.1:8787` 上跑着：

```bash
OWNER_PASSPHRASE='和 .dev.vars 里相同的口令' node scripts/oauth-demo.mjs
```

脚本会检查 401 challenge、两份 well-known 元数据、动态客户端注册、口令同意、令牌交换，以及 `tools/list`。它不打印口令和 access token。没有训记 Key 时不要指望工具能打到真实接口；那需要部署者自己的密钥，本仓库的测试用的是假响应。

## 开发

```bash
npm test
npm run typecheck
npm run lint
```

`npm run typecheck` 会在缺少 `wrangler.jsonc` 时从 example 复制一份（该副本已被 gitignore）。

## 许可和参考

本仓库代码以 MIT 许可发布，见 [LICENSE](LICENSE)。

实现时参考过这些第三方项目的接口整理，没有复制它们的源码：

- [DeliciousBuding/xunji-mcp](https://github.com/DeliciousBuding/xunji-mcp)（MIT）
- [loke-duan/xunji-mcp-server-cf-access](https://github.com/loke-duan/xunji-mcp-server-cf-access)（MIT）
- [Aice-Chen/xunji-mcp](https://github.com/Aice-Chen/xunji-mcp)

训记 Open API 的说明归训记所有。Cloudflare Agents SDK 和 `workers-oauth-provider` 的用法以当前官方文档为准。
