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

## 本地副本

四个 MCP 工具仍然直接读训记，行为与加上 D1 之前相同。D1 是旁边的一份只读副本，给以后的日报 / 周报 / 月报用。这一步只建表和同步，不生成报告。

同步按上海时区的日历日进行。每次调用（定时或手动）只处理**一天**，并且每个上游最多请求一次：

1. 先补最近三天：今天、昨天、前天。用户事后补记或改记录时，这三天会轮着重写。
2. 然后回补更早的一天，从「今天往前第 4 天」开始逐日往前。
3. 回补停在饮食接口允许的最早那天（今天往前 12 个月）。更早的训练记录这一步不拉。

某一天如果上次没写完，下次先把这一天剩下的源补完，再按上面的顺序往下走。

上游失败**不会**写成空的一天，也不会删掉已经存着的行。HTTP 429 会停掉这一轮还没请求的源，把进度记在 `sync_state` 里，下一轮从断点继续；429 不计入失败次数。其它上游错误同一天最多再试 3 次，然后跳过这一天（已有数据保留）。没配某个 API Key 时，只跳过那一个源，另外两个照常写，游标继续走。

训练同步用 `include_full_data: true`，原始 JSON 整段存下来，以后可以不请求训记就重算。写入用一条 `batch()`：同一天先删掉该天的组 / 身体记录，再插入新行，整批成功或整批不动。重复同步同一天不会多出一行。

速率按现有接口来：训练完整读取大约 30 秒一次，饮食和身体大约 15 秒一次；训练按天请求，饮食单次本来可以到 31 天，这里每天只请求一天。定时任务每小时一次，同一轮里三个主机各打一次。若账号层面的限制更严，429 会把剩下的源留到下一小时。

### 表

| 表 | 内容 |
| --- | --- |
| `workout_days` | 一天一行，训练原始 JSON 和 `fetched_at` |
| `sets` | 每个父级组一行：日期、训练序号、动作序号、动作名、组序号、千克重量、次数、完成标记。超级组的 `items` 留在原始 JSON 里 |
| `diet_days` | 热量、蛋白质、脂肪、碳水、记录条数、原始 JSON |
| `body_days` | 身体接口当天的原始 JSON。没有测量的成功读取也会留一行，用来和「没读到」区分 |
| `body_records` | 日期、序号、`type`、数值、单位。腰围沿用上游拼写 `weist` |
| `sync_runs` | 每次尝试的日期、结果、错误、触发方式（`cron` 或 `manual`） |
| `sync_state` | 一行游标：最近几天轮到哪一天、回补到哪一天、未完成的源 |
| `reports` | `daily` / `weekly` / `monthly`，按类型 + 周期起始日唯一。这一步只建表 |

`body_days` 和 `sync_state` 不在最初的六张表名单里：没有 `body_days`，空的身体日和失败就分不清，原始 JSON 也没处放；没有 `sync_state`，每小时只能从 `sync_runs` 里反推进度。

OAuth 状态仍在 KV。登录失败计数的键前缀是 `xunji:login-fail:`。手动同步的失败计数用 `xunji:login-fail:sync:`，和登录页分开。

### 手动同步

`POST /sync`，请求头 `Authorization: Bearer <OWNER_PASSPHRASE>`。口令至少 8 个字符，比较方式和登录页一样（SHA-256 后再做常量时间比较）。没带口令、口令不对、或没配置口令，都是 `401`，正文是 `Passphrase not accepted.`。连续失败 8 次锁定 15 分钟。

成功时 HTTP 200，JSON 里有这一天的 `date`、`status`、每个源的结果，以及 `progress.nextDate`（下一轮会处理的日期）。上游 429 也是 HTTP 200，`status` 为 `rate_limited`；HTTP 429 只留给口令锁定，避免和训记的限速混在一起。

默认**不返回 CORS 头**。口令就是 OAuth 的主人口令。只有 `PAGES_ALLOWED_ORIGINS` 里列出的精确来源（逗号分隔，不要带路径）才会在 `/sync`、`/api/*` 和 `/reports/api/*` 上收到对应的 `Access-Control-Allow-Origin`。没配置或为空时，行为和以前一样。内置报告页仍由这个 Worker 在 `/reports` 提供，和接口同源，不依赖 CORS。

### 免费计划

按 Cloudflare 文档里的 Workers Free 和 D1 Free 来设计（2026-12）：

- 每次调用 CPU 10 ms。只处理一天，避免在一次调用里扫历史。
- 子请求 50 次。一天最多 3 次训记请求，加上一次 D1 读取。
- D1 每次调用 50 次查询。写入合成**一次** `batch()`（一次查询，多条语句）。同一天的组按每 12 条合并成一条 `INSERT`（D1 一条语句最多 100 个绑定参数，这里每组 8 个）。
- D1 每天 10 万行写入、500 万行读取、总存储 5 GB。重写一天会先 `DELETE` 再 `INSERT`，两次都算写入；所以组表只用主键，不再加二级索引。按每小时一天、每天几十到几百个组来算，离 10 万行还远。
- 账号最多 5 个 Cron。这里用其中 1 个：`0 * * * *`（每小时整点，UTC）。
- 不用 Queues、Durable Objects 或其它付费能力。定时和手动可能重叠：写入是幂等的，最坏情况是同一天写两次，或游标被推进两次。

Workers 的 CPU 时间不含等待 `fetch` 和 D1 的时间。本地 `wrangler dev` 不一定打印 CPU 时间。

## 报告

日报、周报、月报只读 D1，不请求训记。结果写进 `reports`（`type` + `period_start`）。已有的同一份会被覆盖。

数字来自同步下来的行和 `workout_days.raw_json`。超级组的子动作在训练原始 JSON 的 `set.items` 里，不在 `sets` 表；统计组数、最大重量和 Epley 估算 1RM 时用这些子动作，父级名字（例如「背」）只是标签，不另算一组。重量或次数为空时不当成 0，不参与最大重量和 1RM。`done: false` 的组计入组数，但不计最大重量和 1RM。

`diet_days` 有一行且 `record_count = 0` 表示同步过、当天没有饮食。完全没有这一行才算缺失。训练和身体同样：有 `workout_days` / `body_days` 就是同步过；训练数组为空、或没有 `body_records`，算「没有记录」，不算缺失。

定时仍是原来的每小时 cron，不另加触发器。按上海时间：

| 时刻 | 做什么 |
| --- | --- |
| 每月 1 日 08:00 | 生成上一个月的月报（若还没有） |
| 每周一 09:00 | 生成上一周（周一到周日）的周报 |
| 每天 10:00 | 生成前一天的日报 |
| 其它整点 | 照旧只同步一天 |

这一小时如果报告已经生成过，就改回同步，不重复计算。错过那个整点要等下一次，或在页面上手动生成。一次调用只做一件事：要么一份报告（4 次按日期范围的读取 + 1 次写入），要么同步一天。月报要解析该月每天的训练 JSON；以一年回填的体积看，最大的一天不到 5 KB，一个月大约 80 KB。这仍可能在组特别多时接近免费计划 10 ms CPU，所以不和同步放在同一次调用里。

页面在 `/reports`，静态文件在 `reports-page/`。口令填在页面上，只随请求发给本站的 `/reports/api` 和 `/sync`。静态页本身没有个人数据；不带口令时接口返回 401。不用 Cloudflare Access。`wrangler.example.jsonc` 把该目录绑成 Worker 静态资源。另有一个独立的 Cloudflare Pages 前端，见下一节；它跨域调用时才需要 `PAGES_ALLOWED_ORIGINS`。

`done: false` 的组在报告里仍计入组数，但不计最大重量和 1RM。Pages 用的 `/api` 更严：完成组数和容量只计 `done: true`。

这些 GET 都要带主人口令，日期范围最多 366 天，只读 D1：

| 路径 | 内容 |
| --- | --- |
| `/api/day?date=` | 一天的训练（含超级组）、按餐分组的饮食、身体记录、同步覆盖 |
| `/api/calendar?from=&to=` | 每天有没有训练 / 饮食 / 身体，以及完成组数，用来画点和热力 |
| `/api/workouts?from=&to=` | 训练列表、每日容量、完成组 / 总组 |
| `/api/exercises` | 动作汇总。可加 `q`、`from`、`to` |
| `/api/exercise?name=&from=&to=` | 单个动作的历史、个人记录、最大重量、容量 |
| `/api/diet?from=&to=` | 热量和营养素、时段日均、每日明细 |
| `/api/body?from=&to=` | 体重、体脂、腰围（`weist`）、臀围（`bot`）和其它围度。可用 `type=` |
| `/api/sync/status` | 最近的 `sync_runs` 和 `sync_state` |

## Pages 前端

`pages/` 是独立的 Cloudflare Pages 应用（Vite、React、TypeScript、Tailwind CSS、Recharts）。它只读 D1 里已经同步的训练、饮食和身体记录，不请求训记，也没有饮水、步数、睡眠、断食、目标或录入表单。界面文案是中文。

五个页面：今日、训练、饮食、身体、报告。口令存在浏览器的 `sessionStorage`（键名 `xunji-owner-passphrase`），请求带 `Authorization: Bearer`。接口地址用 `VITE_API_BASE_URL`，缺省是 `https://xunji-mcp.painless.page`，解锁页上也可以改，方便连本地 Worker。

在 Cloudflare Pages 新建项目时：

| 项 | 值 |
| --- | --- |
| 根目录 | `pages` |
| 构建命令 | `npm run build` |
| 输出目录 | `dist` |
| 环境变量 `VITE_API_BASE_URL` | Worker 的源站，例如 `https://xunji-mcp.painless.page` |

构建时会把这个地址写进页面。`public/_redirects` 把未知路径回退到 `index.html`，刷新子页面不会 404。

然后在 Worker 的 `vars` 里加上 Pages 的精确来源，重新部署 Worker（本仓库的改动不会替你部署）：

```jsonc
"PAGES_ALLOWED_ORIGINS": "https://<项目>.pages.dev"
```

值类似 `https://<项目>.pages.dev`。多个来源用逗号分隔，必须和浏览器地址栏里的 origin 完全一致，不要带路径或多余斜杠。预览部署如果用了另一个域名，也要加进去。没配这个变量时，Pages 页面会因为浏览器拦截跨域请求而打不开数据。

本地同时看页面和接口：

```bash
# 终端 1：Worker。先按上文把迁移应用到本地库，并在 .dev.vars 里写上
# PAGES_ALLOWED_ORIGINS=http://127.0.0.1:4173
npx wrangler dev --local --port 8787 --ip 127.0.0.1

# 终端 2
cd pages
npm install
VITE_API_BASE_URL=http://127.0.0.1:8787 npm run build
npm run preview
```

`/api/exercises` 会扫所选日期里每一天的训练 JSON。一年以内没问题；存了多年的原始 JSON 时，这次读取会比别的接口重。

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
| `DB` | D1 database `xunji-data` | 训练 / 饮食 / 身体副本、同步游标、报告表 |

| 变量 | 作用 |
| --- | --- |
| `MCP_RESOURCE` | 客户端连接的完整 URL，必须是 `https://<主机>/mcp`（本地是 `http://127.0.0.1:8787/mcp`）。令牌绑定在这个值上，差一个斜杠都会失败。 |
| `AUTH_ISSUER` | 授权服务器的 origin，没有路径。生产环境和 `MCP_RESOURCE` 同源。 |
| `PAGES_ALLOWED_ORIGINS` | 可选。允许跨域读取 `/api`、`/reports/api` 和 `/sync` 的精确来源，逗号分隔。空着则不返回 CORS 头。 |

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

3. 创建 D1（这会在你的 Cloudflare 账号里建库；本仓库的变更没有执行它），把返回的 UUID 填进 `DB.database_id`，去掉占位符 `REPLACE_WITH_D1_DATABASE_ID`：

   ```bash
   npx wrangler d1 create xunji-data
   ```

4. 应用迁移。`--local` 只写本机模拟库。`--remote` 会写到 Cloudflare 上的库，确认 `database_id` 已经换成上一步的 UUID 之后再执行：

   ```bash
   npx wrangler d1 migrations apply xunji-data --local
   npx wrangler d1 migrations apply xunji-data --remote
   ```

5. `MCP_RESOURCE` 和 `AUTH_ISSUER` 换成将要部署的主机。`*.workers.dev` 或自定义域名都可以。自定义域名时取消文件末尾 `routes` 注释并改掉域名。
6. 写入密钥：

   ```bash
   npx wrangler secret put OWNER_PASSPHRASE
   npx wrangler secret put XUNJI_TRAIN_API_KEY
   npx wrangler secret put XUNJI_FOOD_API_KEY
   npx wrangler secret put XUNJI_BODY_API_KEY
   ```

7. `npx wrangler deploy`

   部署会带上 `triggers.crons`。在此之前线上的 Worker 没有这个定时任务。`DB.remote` 在模板里是 `false`，这样 `wrangler dev` 用本地 D1，不会连到生产库。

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

本地看定时和手动同步（先把迁移应用到本地库；不要加 `--remote`）：

```bash
npx wrangler d1 migrations apply xunji-data --local
npx wrangler dev --local --port 8787 --ip 127.0.0.1
```

另一个终端：

```bash
curl "http://127.0.0.1:8787/cdn-cgi/local/scheduled?cron=0+*+*+*+*&format=json"
curl -X POST http://127.0.0.1:8787/sync -H "Authorization: Bearer <OWNER_PASSPHRASE>"
```

没配训记 Key 时，这两次都不会请求训记，只在 `sync_runs` 里记下 `not_configured`，并推进游标。有 Key 时才会打到训记。

## 许可和参考

本仓库代码以 MIT 许可发布，见 [LICENSE](LICENSE)。

实现时参考过这些第三方项目的接口整理，没有复制它们的源码：

- [DeliciousBuding/xunji-mcp](https://github.com/DeliciousBuding/xunji-mcp)（MIT）
- [loke-duan/xunji-mcp-server-cf-access](https://github.com/loke-duan/xunji-mcp-server-cf-access)（MIT）
- [Aice-Chen/xunji-mcp](https://github.com/Aice-Chen/xunji-mcp)

训记 Open API 的说明归训记所有。Cloudflare Agents SDK 和 `workers-oauth-provider` 的用法以当前官方文档为准。
