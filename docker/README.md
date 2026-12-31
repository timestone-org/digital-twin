# 部署编排

## edge-gateway

唯一的入口。它做**且只做**：TLS 终结、按前缀反向代理、`auth_request` 前置鉴权、
公开面限流、前端静态资源发布。任何需要读库才能回答的问题都不属于边缘。

`nginx/nginx.conf.template` 是 envsubst 模板，由官方镜像在启动时渲染。

> ⚠ 使用 Compose 固定的 `NGINX_ENVSUBST_FILTER` 白名单。放开过滤器会把
> `$uri` / `$host` 这些 nginx 变量会被 envsubst 一起替换成空串，表现为
> 「路由全乱、鉴权全过」。

部署可用 `OPCUA_UPSTREAM` 指向唯一运行的 OPC UA 管理面，取值为 `host:port`，
默认 `opcua-server:8008`。点位读取和管理仍通过原有边缘鉴权规则。原生客户端使用
实例通告的 `opc.tcp` 地址。

助手与知识库的 API 默认都指向 `ai-server:8009`。切换和回滚时可分别设置
`ASSISTANT_UPSTREAM` 与 `KNOWLEDGE_UPSTREAM`，值为私网 `host:port`。单实例边缘
使用 `nginx -t` 验证配置并热重载，使原工作进程继续处理已有 SSE 与 WebSocket。
再把同一上游写入 Compose 环境文件，供后续启动时渲染。多副本边缘也可逐实例摘流和更新。
两套位置块各自处理鉴权、SSE 与 WebSocket。

### 三处不能改的配置

1. **server 级把身份与权限的 `X-Auth-*` 头置空**。客户端伪造这些头就等于伪造身份；
   只在 `auth_request` 成功后由 `auth_request_set` 重新注入。⚠ 自己写了任何一条
   `proxy_set_header`（含 include `proxy-common.conf`）的 location 不再继承 server 级
   那几行，不挂 `auth-inject.conf` 的就必须在块内再置空一遍；
   `server/services/auth-server/tests/contract/test_edge_gateway.py` 逐个 location 数这一条。
2. **免认证 location 只有那几条**。规则表里的空 `permission_codes` 语义是
   「任意已登录用户放行」而**不是**匿名放行——匿名可达性只由这些 location 保证。
   删掉 `/sessions` 那条就会全站无法登录，且管理员自己也进不去。
3. **`/internal/` 一律 deny**。`/verify` 与权限回查都挂在那下面，
   它们只认服务级密钥，对外暴露等于把鉴权端点交给公网。

### 模型调用鉴权

`/api/v1/platform/open-models/` 使用 `auth-inject.conf`，通过 auth-server 校验用户
APIKey 和 `modeling:view` 权限，再由 platform 校验签名身份。模型调用保留独立 IP
限流和 256 KiB 请求体限制。发布此鉴权切换时需先同步 auth 路由种子，再更新
platform 和边缘配置；切换完成前暂停调用，避免混合版本拒绝请求。详见
[ADR-0062](../docs/adr/0062-模型调用统一使用账号API密钥.md)。

### 缓冲区

`/verify` 的响应头里带 base64 编码的权限集，默认 4k 的 `proxy_buffer_size`
会截断它。配置里显式设了 8k。

### `.mjs` 的 media type

nginx 自带的 `mime.types` 里**没有 `.mjs`**，于是 ES 模块被按 `default_type`
发成 `application/octet-stream`，而浏览器对模块脚本做严格 MIME 检查、当场拒收。
模板的 http 块里补了一条 `types { text/javascript mjs; }`。

⚠ 表现极难对上号：不是 404 也不是 5xx，只是那个模块「没生效」——实测是 pdf.js 的
worker 加载失败、知识库的 PDF 预览一律画不出来，而访问日志里那条请求是干干净净的
200。⚠ 不能挪进 `server` / `location`：`types` 块会**丢掉整份继承**。

### 嵌入页的响应头与日志

受支持业务页可按 [ADR-0051](../docs/adr/0051-任意业务页用API密钥换短期会话后嵌入.md) 以
`?token=<APIKey>&theme=<theme-id>` 进入嵌入模式。有限期与永久 API Key 都可使用，
HTTP/WS 与 HTTPS/WSS 都是受支持的部署形态。

边缘仅做四件可验证的泄漏缩减：

1. 带非空 `token` 或 `embed=1` 的静态入口下发 `Cache-Control: no-store` 与
   `Referrer-Policy: no-referrer`；
2. access log 记从原始请求剥掉 query 的稳定路径，不记 `$request_uri` /
   `$request`；两条公开大屏路径里的票据段进一步固定记成 `<redacted>`；
3. 普通页用 CSP `frame-ancestors 'none'`，带 token 或 `embed=1` 的入口以
   `frame-ancestors *` 允许外域 iframe。原有 `/public/<token>` 大屏也保持可嵌入。
4. 精确的 `POST /api/v1/auth/sessions:from-api-key` 换票路径单列 IP 限流：
   `60r/m`、`burst=20`、超限回 429；该 location 仍 `include auth-inject.conf`，
   绝不是免认证入口。

是否为 `/public/` 要用从原始 `$request_uri` 剥掉 query 得到的
`$original_path` / `$dt_original_path` 判断，不许改成 `$uri`。SPA 的
`try_files` 回落会把 `$uri` 内部改成 `/index.html`，拿它判断会让公开大屏在响应阶段
静默掉回 `frame-ancestors 'none'`。

前端换到短期 access 后会从地址栏移除 `token`、保留 `theme` 并写入
`embed=1`。边缘必须继续认这个标记，否则跨域 iframe 内硬刷新会在前端给出
「凭据已不在内存」的错误页之前，先被 CSP 拦成空白页。

⚠ `frame-ancestors *` **不是父页授权**。本方案没有 origin 白名单，nginx 无法判断
哪个页面可信；拿到 URL 的页面都能嵌入。这些头也清不掉浏览器历史、截图、
上一层反向代理/WAF 或错误日志中的副本。建议为每个嵌入方创建专用最小权限账号并
保留可用的吊销路径。Linux 和 Windows 两份 nginx 配置必须同步改动。

⚠ HTTP 下的嵌入 URL 和 API 密钥会以明文经过网络，被动抓包即可复制。永久密钥
泄漏后不会自动到期，只能人工吊销。HTTPS 仍是推荐部署形态，但不是嵌入的运行时前置。

## Compose 部署入口

| 编排 | 用途 | 环境变量模板 |
| --- | --- | --- |
| [compose.yml](compose.yml) | 默认含 AI 应用栈，连接独立存储 | [根目录 .env.template](../.env.template) |
| [compose.without_ai.yml](compose.without_ai.yml) | 无 AI 应用栈，自带 PostgreSQL、Redis 和 MinIO | [without_ai.env.example](without_ai.env.example) |
| [compose.storage.yml](compose.storage.yml) | 独立 PostgreSQL、Redis、MinIO 和素材桶初始化 | [storage.env.example](storage.env.example) |

### 独立存储

```bash
cd docker
cp storage.env.example .env.storage
# 填写数据库、Redis 和 MinIO 凭据。
docker compose --env-file .env.storage -f compose.storage.yml config --quiet
docker compose --env-file .env.storage -f compose.storage.yml up -d --build
docker compose --env-file .env.storage -f compose.storage.yml ps -a
```

存储编排使用含 TimescaleDB、pgvector 和 pg_trgm 的 PostgreSQL 18 镜像。
默认发布端口绑定宿主机回环地址。跨主机使用时，按部署网络设置
`STORAGE_BIND_ADDRESS` 和宿主端口。等待三项服务健康且 `minio-init` 以 0 退出后，
再启动连接它的应用。

独立存储项目默认名为 `digitaltwin-storage`，数据保存在其专用卷中。已有独立存储
可继续使用原部署配置，切换到本编排时按现有 PostgreSQL 版本和数据目录安排迁移。

### 默认含 AI 应用栈

```bash
cd docker
cp ../.env.template .env   # 填数据库、Redis、对象存储、外部 EMS 库与几个密钥
docker compose up -d --build

# 已有远端 MinerU 时，以上启动命令即可。
# 仅需在本机自建解析器时使用可选 profile：
# docker compose --profile mineru up -d --build
```

与独立存储同机部署时，在 `docker/.env` 中设置
`APP_NETWORK_NAME=digitaltwin-storage`、`APP_NETWORK_EXTERNAL=true`、
`POSTGRES_HOST=postgres`、`REDIS_HOST=redis`、`OSS_ENDPOINT=http://minio:9000` 和
`OSS_UPSTREAM=minio:9000`。使用容器内端口，并让数据库名、账号、凭据和素材桶与
`.env.storage` 一致。若存储设置了 `STORAGE_NETWORK_NAME`，应用应填写同一个网络名。
应用可通过 Compose 的外部网络使用存储服务名，停止两套编排时先停应用。
[Compose 网络说明](https://docs.docker.com/compose/how-tos/networking/)

在「系统 → 模型管理」新建「MinerU 文档解析」供应商，填写完整的部署地址与专用访问密钥，点击「测试连接」，保存后分配给「知识库文档解析」用途。

含 AI 与无 AI 编排共用 `web/Dockerfile`：构建阶段安装锁定的 pnpm 依赖并打包
前端，运行阶段只把 `app/dist` 复制进 Nginx 镜像。默认网关不再依赖宿主机的
`web/app/dist`，无需预先在宿主机运行前端构建。普通镜像为
`digitaltwin/web:${IMAGE_TAG:-dev}`，保留 AI 页面；发布时 `IMAGE_TAG` 使用版本号和
提交 SHA。Nginx 配置仍由现有只读挂载与环境模板提供，页面、API 和素材路径不变。

只更新页面时，在 `docker/` 中运行以下命令；它只重建并替换网关：

```bash
docker compose up -d --build --no-deps edge-gateway
```

开发时需要直接使用宿主机产物，可显式叠加 `web-host.override.yml`；默认命令不会
读取该文件。先在仓库根构建，再执行：

```bash
corepack pnpm@11.21.0 --dir web build
cd docker
docker compose -f compose.yml -f web-host.override.yml up -d --build --no-deps edge-gateway
```

该覆盖只增加只读的 HTML 目录挂载，保留原网关镜像、配置和依赖。之后重新构建宿主
`dist` 即可更新页面；恢复镜像内页面时用不带该覆盖的命令重新创建网关。

共享值（`AUTH_EDGE_SERVICE_KEY` 等）的回退链**必须每个服务都写全**：
少写一处就是非对称失效——发送端有值、接收端没有，一律 403，
而现象与原因隔得极远。

### 无 AI 应用栈

使用完整编排 `compose.without_ai.yml` 和 `docker compose` 命令。该文件显式声明全部非 AI
服务与参数，不依赖或叠加 `compose.yml`。从完整仓库构建时仍需 `server/`、`web/`
源码、各 Dockerfile、`docker/minio/` 和 `docker/nginx/` 配置；单独复制 YAML 不是完整的离线部署包。

```bash
cd docker
cp without_ai.env.example .env.without_ai
# 编辑 .env.without_ai，填写所有必填项；IMAGE_TAG 使用版本号-提交SHA-no-ai。
docker compose --env-file .env.without_ai -f compose.without_ai.yml config --quiet
docker compose --env-file .env.without_ai -f compose.without_ai.yml up -d --build
docker compose --env-file .env.without_ai -f compose.without_ai.yml ps -a
```

页面入口为 `http://localhost:8080/ai/`（端口由 `EDGE_HTTP_PORT` 控制）。
该部署包含 PostgreSQL 18 / TimescaleDB、Redis、MinIO、认证、平台的 API / worker /
publisher、采集、OPC UA、实时通道和边缘网关。历史归档迁移需要 TimescaleDB，不能
直接替换为普通 `postgres` 镜像。迁移执行五个核心代码单元及可选层级图的独立迁移链，跳过助手与知识库，
因此无需 pgvector、嵌入模型或 AI 凭据。初始化作业失败会阻断本次应用启动。

基础设施固定版本如下，数据库和 Redis 镜像同时固定多架构 digest，支持 amd64 / arm64：

| 组件 | 固定版本 |
|---|---|
| PostgreSQL / TimescaleDB | 18.6 / 2.31.0（`timescale/timescaledb:2.31.0-pg18`） |
| Redis | 8.10.3（`redis:8.10.3-alpine`） |
| MinIO | `RELEASE.2025-10-15T17-29-55Z`，官方提交 `9e49d5e7` |
| MinIO Client | `RELEASE.2025-08-13T08-35-41Z`，官方提交 `7394ce0d` |

MinIO 与客户端由 `docker/minio/Dockerfile` 构建，不依赖 `minio/minio` 或 `minio/mc`
公开镜像仓库。构建固定官方 GitHub 提交、校验源码归档 SHA256，使用上游 `go.sum`
验证依赖；首次构建需要访问 Docker Hub 基础镜像、GitHub、Go 模块代理与 Debian 软件源。
两者使用具体版本和源码提交作为本地镜像 tag，`pull_policy: build` 保证启动时使用构建流程。
官方版本依据见 [TimescaleDB 发布](https://github.com/timescale/timescaledb/releases/tag/2.31.0)、
[Redis 发布](https://github.com/redis/redis/releases/tag/8.10.3)、
[MinIO 发布](https://github.com/minio/minio/releases/tag/RELEASE.2025-10-15T17-29-55Z)
与 [mc 发布](https://github.com/minio/mc/releases/tag/RELEASE.2025-08-13T08-35-41Z)。

该数据库配置用于全新 PostgreSQL 18 数据卷，挂载目录是 `/var/lib/postgresql`，
镜像内部数据目录是 `/var/lib/postgresql/18/docker`。已有 PostgreSQL 16 / 17 数据卷
须先按 [PostgreSQL 主版本升级流程](https://www.postgresql.org/docs/18/upgrading.html)
执行备份恢复或 `pg_upgrade`，不能直接换镜像启动。MinIO 以 UID 10001 运行；复用已有
对象存储卷时须另行确认写权限，编排不会自动修改旧卷归属。

前端由 `web/Dockerfile` 在容器内构建，新入口固定传入 `VITE_AI_ENABLED=false`：
隐藏各工作面的 AI 助手、知识库和系统模型供应商管理入口，相关页面 URL 返回
前端 404；分析建模、达标预测、报告等业务页面保留。该编排不启动 `ai-server`、
`ai-worker` 或 MinerU。该开关控制界面和路由，
不替代后端权限校验。原部署的前端默认仍启用这些功能；修改开关后必须重新构建。

无 AI 网关会提前对助手、知识库和模型供应商目录 API 返回 HTTP 404，业务接口仍走原有路由。
内置 PostgreSQL 的就绪探针连接容器内 TCP 端口，等待初始化进程结束后数据库接受 TCP 连接。

无 AI 网关同时拦截 `/api/v1/ai` 及其子路径，并通过 `disable-ai-page.conf` 在 SPA
页面中添加禁用标记。使用宿主机静态资源覆盖时，需要使用支持该标记的前端版本。
构建开关或网关任一处禁用，助手、工作流建议、知识库、模型管理和智能检索开关均隐藏。
系统鉴权与已有权限记录保持不变。

平台所有角色的 `PLATFORM_AI_BASE_URL` 固定为 `null`，不会注册语义索引任务。
点位选择器保留名称、编码、描述、单位、来源与协议的关键词查找，精确编码优先。
只有已配置 AI 服务但模型缺失或异常的站点才显示语义降级提醒。
在仓库根运行 `bash scripts/ai-harness.sh --no-ai` 可用独立空库检查这些约定。
详见[统一服务的回归说明](../docs/AI_SERVICE_CONSOLIDATION_PLAN.md#回归-harness)。

现有平台启动配置仍要求 `ACSOURCE_HOST/USER/PASSWORD/DB`，须填写现场只读 EMS
连接；本编排不部署 EMS。该系统暂时不可达时，仅相关空调数据查询不可用，其他业务
照常启动。内置数据库、Redis、MinIO 的连接地址按专用模板填写，不沿用外部部署地址。
`POSTGRES_USER` 同时用于内置库初始化与业务连接；若要分离迁移和业务权限，须另外
配置数据库角色、授权及 `MIGRATION_POSTGRES_*`。

`without_ai.env.example` 按业务分组列出本编排全部输入变量，包含 BDM、报告 API 连接与定时
生成、台账聚合与保留期、建模队列与预算、PLC/HTTP 采集允许清单、连接池、迁移账号、
日志和实时订阅参数。可选项保持代码默认值；带 `#` 的项取消注释后才生效。
**新部署只读取命令指定的 `.env.without_ai`，不会自动合并旧的 `docker/.env`**。
已有现场配置需按需迁入该文件；不要直接覆盖整份模板里的内置数据库和对象存储地址。

需要能管取数时，在 `.env.without_ai` 的 BDM 分组配置以下六项；模型算子的
`PLATFORM_MODELING_NODE_TIMEOUT_S` 默认 300 秒：

```dotenv
PLATFORM_BDM_ENABLED=true
PLATFORM_BDM_BASE_URL=https://bdm.example.com
PLATFORM_BDM_API_KEY=
PLATFORM_BDM_TIMEZONE=Asia/Shanghai
PLATFORM_BDM_TIMEOUT_S=10.0
PLATFORM_BDM_LOAD_TIMEOUT_S=120.0
```

把示例地址替换为现场 HTTP(S) origin（不带 `/api` 路径、查询参数或账号），填写
接口方分配的 32–256 个无空白 ASCII 字符 Key。预算须满足
`BDM_TIMEOUT_S < BDM_LOAD_TIMEOUT_S < MODELING_NODE_TIMEOUT_S`，且受启动校验的
范围限制。以上配置只传到平台后端各角色，不传给前端构建；关闭 AI 不会关闭 BDM。
修改后用同一组 `--env-file`、`-f` 参数重新执行 `up -d`，重建容器后才会注入新值。

层级图继续作为非 AI 可选服务提供，默认只建空 schema：

```bash
docker compose --env-file .env.without_ai -f compose.without_ai.yml --profile hierarchy up -d --build
```

启用后入口为“工具 → 层级图”；单独恢复该服务不需要 AI 助手或知识库。

无 AI 栈继续使用项目名 `digitaltwin-no-ai`，便于接续现有命名卷。已有部署可将
原环境文件路径继续传给 `--env-file`，启动时指定新的 `compose.without_ai.yml`。
同机并行启动时要在 `.env.without_ai` 为 HTTP、MinIO 管理台与 OPC UA 端口池选择空闲端口。
数据库和 Redis 不发布宿主端口；MinIO 管理台仅可从本机
`http://127.0.0.1:9001` 访问，对象字节经页面同源 `/oss/` 访问。
MinIO 初始化只公开 `models/`、`images/`、`icons/`，`staging/` 保持私有。

停止时使用同样的参数执行 `down`（不加 `-v`，保留数据）。备份须包含
`postgres-data`、`redis-data`、`minio-data`、`opcua-pki` 及 `collector-opcua-pki` 五个命名卷。
PostgreSQL 的初始化变量只对空数据卷生效，已有数据库的密码须通过数据库另行修改。

### 内置素材

完整应用栈和无 AI 应用栈在素材桶就绪后执行平台种子。种子校验随部署镜像提供的
[素材包清单](../server/services/platform-server/seed-assets/manifest.json)，把缺失的文件写入
MinIO，并在素材库登记固定的 ID。大屏可通过这些 `asset:<uuid>` 引用选择模型、图片和图标。
重复执行保留已经登记的素材名称及其当前内容版本。MinIO 恢复时，种子会根据登记的
类型、大小和内容摘要补齐可核对的内置原件。同名对象与登记记录或素材包冲突时，初始化
会报错。已上传的素材、替换版本和压缩档须从对象存储备份恢复。
 [素材来源和许可证](../server/services/platform-server/seed-assets/SOURCES.md)

### 必配项

密钥与地址类**都没有默认值，缺失即拒绝启动**——进程会在第一秒把缺的变量名逐个
打到 stderr 并以退出码 2 退出，编排器据此判定启动失败。

| 变量 | 谁读它 | 说明 |
|---|---|---|
| `POSTGRES_*` / `REDIS_*` | 全部七个代码单元 | 一库多 schema、一个 Redis 实例同一个 `db` |
| `AUTH_JWT_SECRET` / `AUTH_EDGE_SIGNING_SECRET` / `AUTH_EDGE_SERVICE_KEY` | auth（后两个 platform ×3 / opcua / realtime / AI API 与 worker / 边缘也读） | 各 32 字节以上 |
| `OSS_ENDPOINT` `OSS_ACCESS_KEY` `OSS_SECRET_KEY` | `minio-init` / platform ×3 / AI API 与 worker | 对象存储在本编排之外（ADR-0015）。`OSS_UPSTREAM` 另给边缘，**只能是 `host:port`、不带 scheme**——带了 nginx 直接起不来 |
| `COLLECT_CREDENTIAL_SECRET` | platform ×3 | 数据源口令的加密密钥（≥32 字符）。换钥后旧密文解不开，界面上重填即恢复 |
| `LLM_PROVIDER_SECRET` | ai-server | 模型供应商目录与凭据的加密密钥（ADR-0041）。留空即目录整个缺席 |
| `AUTH_SEED_ADMIN_PASSWORD` | `database-migrate` | **绝不给默认值**——弱默认的管理员口令等于没有口令 |
| `ACSOURCE_HOST` `ACSOURCE_USER` `ACSOURCE_PASSWORD` `ACSOURCE_DB` | platform | 现场 EMS 的 SQL Server，**只读**；compose 把它们转成 `PLATFORM_SQLSERVER_*` |
| `ACSOURCE_PORT`（默认 1433）`ACSOURCE_TIMEZONE`（默认 `Asia/Shanghai`） | platform | 有默认值，取值差异不是行为差异 |

⚠ `ACSOURCE_TIMEZONE` 是**外库时间列的时区口径**，不是展示时区。外库存的是没有
时区信息的当地时，对外一律 UTC，填错的表现是整屏数据平移几个小时而不报任何错。

⚠ EMS 不可达**不影响启动，也不影响就绪**：空调数据面返回 503，台账页与空间配置页
照常工作（[ADR-0009](../docs/adr/0009-空调原始数据由平台直读外部EMS库.md)）。

### 能管取数

使用默认 `compose.yml` 时在 `docker/.env` 中配置；使用 `compose.without_ai.yml` 时在
`docker/.env.without_ai` 中配置。设置 `PLATFORM_BDM_ENABLED=true`、`PLATFORM_BDM_BASE_URL`
和 `PLATFORM_BDM_API_KEY`，共用环境段会传给 platform 各角色。时间口径与请求预算
由 `PLATFORM_BDM_TIMEZONE`、`PLATFORM_BDM_TIMEOUT_S`、
`PLATFORM_BDM_LOAD_TIMEOUT_S` 配置。Key 仅由后端发送，不写入镜像或前端构建参数。

使用新算子前须更新所有 platform worker，再更新 API 和前端；环境文件改动后须
重新创建容器才能注入新值。操作与数据边界见 [能管取数](../docs/MODELING_DESIGN.md#能管取数)。

### 迁移与种子

迁移随 `docker compose up` 自动执行，操作方法见下方「迁移与种子（自动）」。
数据库必须支持 TimescaleDB、pgvector 与 pg_trgm；知识库扩展安装在 `knowledge`
schema，`KNOWLEDGE_EMBEDDING_DIMENSIONS` 必须与所用嵌入模型维数一致。
维数变更需要专门迁移及重新解析已有文档，不能仅改环境变量。

### 认证管理审计来源

Docker 网关转发认证管理请求时携带它观测到的客户端地址，认证服务验证服务证明后
写入审计。先更新认证服务，再更新 Docker 网关。两端继续共用部署的
`AUTH_EDGE_SERVICE_KEY`。混合版本期间按连接地址记录，历史审计记录保留原样。
详见 [ADR-0065](../docs/adr/0065-认证审计采用可信边缘来源地址.md)。

### realtime-hub 的两处部署前置

**`/api/v1/realtime/ws` 是一条免认证 location，这不是漏了 `auth_request`。**
WS 的 token 走 `Sec-WebSocket-Protocol` 子协议，而 `auth_request` 的子请求带不上它——
挂上去的结果是所有握手一律 401。认证在 hub 内部完成：它自己验签名、验过期、
按每个主题声明的权限码判订阅。

**WS 那条 location 的读写超时是 3600s，不是共用的 25s。** `proxy-common.conf` 里那个
值是给请求-响应用的；套在长连接上，**每条空闲 25 秒的连接都会被切断**，表现是
「前端每隔半分钟重连一次」，查起来会一路怀疑到应用层。客户端的心跳周期必须小于它。

### collector-server 的 OPC UA 客户端证书

两套应用编排均使用独立的 `collector-opcua-pki` 卷持久保存采集器的客户端应用身份。
首次加密连接前在 OPC UA 采集页手动创建客户端证书。请保护证书卷与备份，换证后需让现场服务端信任新证书。
若使用手工只读挂载，请单独保护和备份宿主机证书目录。
首次信任、公钥证书导出与手工挂载见[加密采集指南](../docs/COLLECT_DESIGN.md#512-opc-ua-加密采集)。

### opcua-server 的两处部署前置

**端口段必须与 `OPCUA_PORT_POOL` 逐字一致。** compose 里的 `ports` 映射决定了哪些端口
真的能从外面连进来；配置里的池只是服务自己的账本。两者不一致时，服务会把池外的端口
分配出去、状态显示「运行中」，而上位机连不上——这是最难排查的一类故障。

**`opcua-pki` 卷装着全部实例的服务器私钥。** 它不进镜像层、不进数据库，也因此
**不随数据库备份一起走**。卷丢了等于全部实例的证书作废，每台上位机都要重新信任新证书。
备份策略要单独覆盖它。

### AI 服务与助手模型

`ai-server` 提供助手与知识库 API，监听默认私网端口 `8009`。`ai-worker` 使用同一
镜像处理知识库后台任务。完整编排默认启用两组 API，`AI_ASSISTANT_ENABLED=false`
或 `AI_KNOWLEDGE_ENABLED=false` 可单独关闭其中一组，迁移作业也只运行启用模块的链。
仅部署助手时无需 pgvector。在 Compose 环境文件中设置 `AI_KNOWLEDGE_ENABLED=false`
和 `ASSISTANT_KNOWLEDGE_BASE_URL=`，禁用知识库入口和工具。启动时将 worker 副本数设为零。

```bash
docker compose up -d --build --scale ai-worker=0
```

已有知识库时先暂停新任务入口，等待在途任务交接后再关闭 worker。仅部署知识库时设置
`AI_ASSISTANT_ENABLED=false`，正常启动 API 和 worker。整套禁用 AI 使用无 AI 编排。

平台通过 `PLATFORM_AI_BASE_URL` 转交原模型管理路径与点位嵌入请求。API 使用
`AI_LLM_PROVIDER_SECRET` 解密存量凭据，Compose 兼容 `PLATFORM_LLM_PROVIDER_SECRET`
和 `LLM_PROVIDER_SECRET`。保留原值及 `AI_CATALOG_REDIS_DB` 的平台 Redis 库号。
worker 经 `KNOWLEDGE_LLM_BASE_URL` 取目录，无需解密密钥。两条内部地址默认都指向
`ai-server:8009`。切换前核对目录表授权，见[发布步骤](../docs/AI_SERVICE_CONSOLIDATION_PLAN.md)。

#### 从双服务部署切换

助手、知识库、平台转发和摄取 worker 默认使用同一 API 地址。升级时清除原有的
`ASSISTANT_KNOWLEDGE_BASE_URL`、`ASSISTANT_UPSTREAM` 和 `KNOWLEDGE_UPSTREAM`
旧地址覆盖，再用 `docker compose config` 核对解析结果。助手不使用知识库工具时可以
显式将 `ASSISTANT_KNOWLEDGE_BASE_URL` 设为空串。服务无需旧容器的 DNS 别名。

已使用当前网关模板的站点可按下例将两组原 URL 一并切到通过验收的 API。

```bash
docker compose exec -T \
  -e ASSISTANT_UPSTREAM=ai-server:8009 \
  -e KNOWLEDGE_UPSTREAM=ai-server:8009 \
  edge-gateway sh -eu <<'SH'
config=$(mktemp /etc/nginx/nginx.conf.candidate.XXXXXX)
trap 'rm -f "$config"' EXIT
envsubst '${AUTH_EDGE_SERVICE_KEY} ${OSS_BUCKET} ${OSS_UPSTREAM} ${OPCUA_UPSTREAM} ${ASSISTANT_UPSTREAM} ${KNOWLEDGE_UPSTREAM}' \
  < /etc/nginx/templates/nginx.conf.template > "$config"
nginx -t -c "$config"
mv "$config" /etc/nginx/nginx.conf
nginx -s reload
SH
```

逐前缀验证后，将通过验收的上游写入 Compose 环境文件。按
[整合方案](../docs/AI_SERVICE_CONSOLIDATION_PLAN.md) 交接 worker，并在回滚窗口内保留原配置、备份和旧镜像。

既有 `ASSISTANT_*` 与 `KNOWLEDGE_*` 可直接复用。统一 HTTP 关停预算可通过
`AI_APP_DRAIN_TIMEOUT_S` 与 `AI_APP_READINESS_WITHDRAW_S` 配置，未设置时 Compose
依次使用知识库、助手的旧值，再回到默认值。

**接几路模型在界面上配**。在系统管理 → 模型管理里新建供应商，
先选类型（OpenAI 兼容端点 / Codex 订阅），再配这一类要的那几项
（[ADR-0041](../docs/adr/0041-订阅账号凭据归平台持有.md)）。
配出来的每一路都是面板下拉里的一档，会话自己选走哪一路。

下面这两组环境变量是**按类型逐格**的永久默认值：目录里配了同一类型的供应商就以
目录为准，一路都没配时才轮到它们。存量部署一行不改也照常跑。

| 变量 | 说明 |
|---|---|
| `ASSISTANT_MODEL_ENABLED` / `ASSISTANT_MODEL_API_KEY` | 按量计费那一路。开关为真却没配密钥（**空串同档**）= 启动即失败 |
| `ASSISTANT_MODEL_BASE_URL` / `_CHAT` / `_VISION` / `_TIMEOUT_S` | 端点与模型代号。换供应商是改这几行，不是改代码 |
| `ASSISTANT_MODEL_STREAM_ENABLED` / `_EXTRA_BODY` | 逐字流式开关、透传的额外请求体（一段 JSON 对象） |
| `ASSISTANT_MODEL_CONTEXT_TOKENS` | 上下文总容量，默认 32768；按实际端点容量配置，自动压缩会预留输出空间。前端估算用量明确标注“约” |
| 订阅账号那一路 | **不在环境变量里**：去「系统管理 → 模型管理」建一路「Codex 订阅」形态的供应商并登录一次（ADR-0041），加密用的是 `AI_LLM_PROVIDER_SECRET` |
| `ASSISTANT_CODEX_REASONING_EFFORT` | 那一路没配推理档位时的缺省（`low`/`medium`/`high`/`xhigh` 闭合集合） |
| `LLM_PROVIDER_SECRET` | 模型供应商目录与凭据的加密密钥（ADR-0041）。**配上它才配得出供应商**；留空即目录整个缺席，两边各用各的环境变量 |

⚠ 两侧的环境变量都是永久默认值，但让位口径不同：助手的 `ASSISTANT_MODEL_*`
按**接入形态**让位，只要目录里已有启用的 `openai_compat` 供应商就不再装这一档；
知识库的 `KNOWLEDGE_*` 按**用途分配**让位，该用途未分配时才回退。存量部署在目录
为空时一行不改照常跑。

环境变量清单统一维护在根 `.env.template`，`.env.example` 是相同内容的兼容副本。
必填项留空，每项用一行说明；可选项默认注释。Compose 按服务白名单透传，
各角色复用同一份配置；共享数据库、Redis、对象存储和身份密钥使用模板里的公共变量。
可空配置填 `null` 表示未配置，空字符串保留原有语义；容器实例名未设时自动取 hostname。
固定角色、schema、监听地址、端口和卷路径由 Compose 管理，模板中已注明。
前端 `VITE_*` 是构建参数，需要由 `web/Dockerfile` 声明并由 Compose 的
`edge-gateway.build.args` 传入；修改后重新构建网关镜像。普通编排固定启用 AI 页面，
no-ai 编排固定传入 `VITE_AI_ENABLED=false`，不会从容器运行时环境改变已打包页面。

⚠ **订阅那一路配好之后还要登录一次。** 去 系统管理 → 模型管理 页面，在那一路
供应商下面走设备码登录（需要 `llm:manage`）；不登录的话面板上这一路是灰的，
标「未登录」。令牌整包加密存在 `platform.llm_provider_credentials`，**一路供应商
一行**、助手与知识库共用（ADR-0041）——换掉 `AI_LLM_PROVIDER_SECRET` 等于
那些行解不开，界面上会变回「从来没登录过」。

⚠ **`ASSISTANT_MODEL_TIMEOUT_S` 要小于边缘那条事件流 location 的
`proxy_read_timeout`（300s）**，否则边缘先掐断，服务端这条超时与它的失败分档一次
都轮不到，而现象是「助手转了半分钟然后什么都没发生」。

### 知识库的部署前置

启用知识库时同时运行 `ai-server` 和 `ai-worker`。API 登记来源与文档并提供检索，
worker 负责解析、向量摄取、来源版本发布及重嵌。
两个角色从同一 Compose 环境配置读取队列、对象存储与知识库连接。可增加 worker
副本，由 Redis 消费组分配任务。见 [ADR-0066](../docs/adr/0066-助手与知识库由同一AI服务承载.md)。

**pgvector 是硬依赖。** `database-migrate` 装 `vector` 与 `pg_trgm` 并建三个索引
（[ADR-0045](../docs/adr/0045-向量与关键词索引改为硬依赖.md)）。库上装不了 = 迁移
失败 = 知识库整个起不来。**这是有意的**：如果留一条「装不上就不建索引也照跑」的
回退档，它在界面上与真检索长得一模一样，坏了没人看得出来。⚠ 扩展装进 `knowledge` 这个 schema 而不是 `public`——应用连库时
`search_path` 恰好只有本服务那一个 schema，装错地方报的是「type vector does not
exist」，与「装没装扩展」这件事看着毫无关系。

**桶与素材共用，但 `knowledge/` 前缀不许匿名可读。** 原件与插图落在同一个桶的
`knowledge/` 下，一律经知识库的受管端点取字节。匿名可读的**只有**
`models` / `images` / `icons` 那三个给现场大屏机取素材的前缀。

**DOCX 图形预览依赖 LibreOffice。** AI 服务镜像内置无 GUI Writer 与中文字体。
夜间 CI 对镜像导出的根文件系统执行 800 MiB 体积检查，并验证实际 DOCX 预览。
worker 把 DOCX 派生为私有 PDF，浏览器优先画 PDF。关掉生成开关或单份转换失败时，
正文照常摄取，前端退回兼容预览并提示复杂图形可能缺失（ADR-0054）。
首次从不支持摄取期次的版本升级时，让 `KNOWLEDGE_INGEST_GENERATION_WRITE_ENABLED=false` 随新代码滚完；
确认所有旧 knowledge worker 消失后再改 `true` 做第二次滚动。fresh install 可直接开。
开闸后若回滚到旧镜像，先暂停知识库写入口并停完新版 worker，再回滚 API/worker；
不能让旧 API 发出的无 generation 消息被仍在运行的新版 worker 消费。

**五组能力开关，每组都是「开着却不给所需配置 = 启动即失败」。**

| 开关 | 关着时 |
|---|---|
| `KNOWLEDGE_EMBEDDING_ENABLED` | 文档照常摄取，检索**如实**回「这个库还没建索引」——不是返回空表，空表与「确实没有相关内容」长得一模一样 |
| `KNOWLEDGE_MODEL_ENABLED` | agentic 检索策略**如实不可用**，不悄悄退化成 naive |
| `KNOWLEDGE_OFFICE_PREVIEW_ENABLED` | 不再生成新的 DOCX PDF；已有派生物仍可读，缺席时退回兼容预览 |
| `KNOWLEDGE_MINERU_ENABLED` | 不收 PDF：上传面给的是一句点得出名字的错，而不是一份状态 ready 却检索不到的空文档 |
| `KNOWLEDGE_ASR_ENABLED` | 对话页没有麦克风键 |

⚠ **真正走哪一路由模型目录说了算**（ADR-0041）：`KNOWLEDGE_EMBEDDING_*` /
`_MODEL_*` 只是目录里没给这个用途分配时的永久默认值。
⚠ **`KNOWLEDGE_MODEL_CONTEXT_TOKENS` 不要凭印象填**：`0` = 不知道、一格都不收紧；
本地 llama.cpp 看 `/props` 的 `n_ctx`，它是启动参数，多半远小于模型的训练长度。
填大了等于没填，表现是窗口小的模型**每次都在同一步失败**，而端点回的 400 与长度
毫无关系。
⚠ **浏览器开麦要 HTTPS 或 localhost**，这是浏览器的安全上下文要求，与本仓无关：
`http://` 的页面上 `getUserMedia` 根本不存在。现场部署要给边缘配 TLS。

### 素材直传暂存到期

MinIO 保存原始上传七天，按对象最后修改时间计算。适用前缀为
`staging/model/`、`staging/image/`、`staging/icon/` 和 `staging/replacements/`。
签名凭证有效 900 秒。首次确认的 `staging/confirmations/` 副本和
`upload-claims/` 认领是中断恢复的依据，应排除在生命周期规则外。
`models/`、`images/`、`icons/`、模型历史版本和私有知识库前缀也应排除。

Linux 完整栈与无 AI 栈的 `minio-init` 负责建桶及设置匿名读取策略。生命周期由
对象存储管理员在独占配置变更窗口执行，避免 MinIO 的整份配置更新与另一个写者互相覆盖。
在该窗口内用配置好的 `mc` 别名与实际素材桶名替换下面的 `alias/bucket`。
先将导出文件保留为回滚依据。如果服务明确返回 `NoSuchLifecycleConfiguration`，
用 `{"Rules":[]}` 作为输入；认证、网络或其他失败必须先解决。

```sh
mc ilm rule export alias/bucket > lifecycle.before.json
python3 docker/minio/merge_staging_lifecycle.py lifecycle.before.json > lifecycle.proposed.json
```

核对差异应只有缺少的到期规则，已有规则应逐条保留；如出现重叠或 ID 冲突，脚本会
停止，需由管理员先确认既有规则。已有四条规则时 `--check` 返回成功，直接结束本次
变更。需要新增规则时，在仍持有独占变更窗口的情况下导入并重新读取核对：

```sh
mc ilm rule import alias/bucket < lifecycle.proposed.json
mc ilm rule export alias/bucket > lifecycle.after.json
python3 docker/minio/merge_staging_lifecycle.py --check lifecycle.after.json
```

对比导出结果与原配置，确认其他规则仍在。MinIO 后台扫描异步执行到期；
启用后已超过七天的匹配对象也会到期。如果素材桶已启用版本控制，这些规则只管理
当前对象，非当前版本与删除标记的回收由对象存储管理员另行决定。

## 迁移与种子（自动）

一个 `database-migrate` 作业依次调用各属主的 Alembic 链，并执行 auth/platform
种子。完整部署包含八条链，其中 AI 服务分别执行助手与知识库两条链，各有版本表。
全部成功后才启动后端角色。
任一步失败立即退出，已经成功的链不会回滚；排除故障后再运行可继续推进。
设计取舍见 [ADR-0058](../docs/adr/0058-数据库迁移由单一部署作业调度.md)。

专用迁移镜像不安装 Node、LibreOffice 或业务模型工具，运行账号为非 root。
platform API/worker/publisher 共用一个服务镜像，AI API/worker 共用另一个。
Compose 各角色引用同一份构建定义，单独启动 worker 时也能构建所需镜像。`IMAGE_TAG` 建议填版本与 Git SHA。

```bash
# 改动后构建迁移与应用镜像，迁移先行。
docker compose up -d --build

# 单独执行完整迁移，不启动应用。
docker compose run --rm --no-deps database-migrate

# 只执行一个属主迁移与其种子，不改正在运行的应用。
docker compose run --rm --no-deps database-migrate --service auth-server

# 执行 AI 服务启用的迁移链。
docker compose run --rm --no-deps database-migrate --service ai-server
```

`--service ai-server/assistant` 与 `--service ai-server/knowledge` 可预先执行指定的一条链。
旧脚本的单链参数会映射到同一目录，不会启动额外进程。
`--skip-ai` 可只运行非 AI 迁移。

`MIGRATION_POSTGRES_USER` / `MIGRATION_POSTGRES_PASSWORD` 可配置具有 DDL/扩展权限的
独立账号，不配置时沿用 `POSTGRES_USER` / `POSTGRES_PASSWORD`；业务容器只接收
业务账号。启用独立账号前，数据库管理员须为业务账号配置目标 schema 的使用权限、
已有表/序列的读写权限及迁移账号新建对象的默认权限；作业不会自动授权。
迁移开始前等待数据库真正可查询，默认上限 120 秒；每条迁移/种子命令
默认上限 600 秒，两者分别由 `MIGRATION_DATABASE_WAIT_TIMEOUT_S` 与
`MIGRATION_COMMAND_TIMEOUT_S` 调整。

作业持有数据库会话锁：另一个部署正在迁移时立即拒绝；连接丢失时终止正在执行的
命令。超时或写失败不会自动重试。迁移只能包含扩展步，破坏性变更仍需遵循
扩展—收缩两次发布规则；回滚应用镜像不回滚数据库结构。

种子每次执行，用于同步内置权限码、路由规则及平台预设；已有管理员账号不会被
重设密码，`AUTH_SEED_ADMIN_PASSWORD` 仅在管理员缺失时使用。对象存储初始化
仍由 `minio-init` 负责；MinerU 权重初始化仍只在 `mineru` profile 下执行。

### 前端页面路径

前端统一从 `/ai/` 访问；容器与 Windows Nginx 配置将该前缀映射到现有
`dist` 根目录，并回退到 `/ai/index.html` 支持深层页面刷新。旧页面地址重定向
到 `/ai` 下并保留查询参数；API `/api/` 与素材 `/oss/` 不变。Docker 部署更新时重建
并重新创建网关；Windows 部署仍需手动构建前端、替换 `dist` 并重载对应 Nginx 配置。

### 模型素材上传大小

单个三维模型最多 2 GB（2,147,483,648 字节）。大小上限由 platform 素材类型目录
下发，前端提示、新上传与重新上传的签名策略、确认时的对象大小校验共用该上限。
图片仍最多 16 MB，图标仍最多 512 KB。

Linux 与 Windows 网关的 `/oss/` 请求体上限为 `2049m`，在 2 GB 文件之外
预留 1 MB 的 multipart 表单开销；对象存储的签名策略仍严格限制文件大小为 2 GB。
升级时更新 platform API 并重载对应 Nginx 配置，刷新素材页即可取得新的上限。

### 模型素材重新上传

先执行 platform 数据库迁移，再排空并升级旧 `platform-worker`，随后更新
platform API 与 Nginx，最后发布前端。旧 worker 不识别内容版本，不能与新的
重新上传入口并行使用。模型取回经过 `/oss/resolve/models/`，因此不能只更新前端。

已有 `asset:<uuid>` 引用和大屏配置无需迁移；素材名称、ID 与创建信息保持不变。
新压缩档就绪前读取当前版本原件。旧内容版本保留至删除该素材时一并清理。

### 可选层级图

在 `docker/` 中运行
`docker compose --profile hierarchy up -d --build auth-server hierarchy-server edge-gateway`
启用独立 `hierarchy-server` 并构建前端网关，
前端入口为“工具 → 层级图”（`/ai/tools/hierarchy`）。默认编排不启动该服务，
边缘用运行期 DNS 解析，服务缺席不阻断网关。能力探测失败仅隐藏对应入口。

统一迁移作业包含 hierarchy 独立迁移链；默认部署也建立空 schema，不启动绘图
服务。认证种子登记 `hierarchy:view` 与 `hierarchy:manage`，只读角色可以查看
自己的项目，管理权限用于创建、导入、修改与删除。服务镜像仅安装 lib 与自身。
升级先执行迁移与认证种子，再启动可选服务、重建并重新创建前端网关，让入口脚本重新渲染
Nginx 模板；用 `docker compose exec edge-gateway nginx -t` 验证加载配置。停用时停止
`hierarchy-server` 并移除 profile，项目数据保留，刷新页面后入口隐藏；代码回滚不回滚数据库。

项目默认按账号隔离。JSON 与 Excel 可与 Layerflow v1 案例互导；PDF 导出打开
浏览器打印窗口，选择“保存为 PDF”。SVG / PNG 均导出完整图纸。

### local16 额外开机组合点位

额外组合发布器使用包含该入口的 `digitaltwin/platform-server` 镜像。发布程序及训练窗口校验随镜像交付。现场保留 `platform-server.env` 和 `hvac-observed/observed.json`；迁移主机时须一并恢复这两份配置。映射内每个房间包含 `name`、`room`（房间 UUID）、`model`（已训练模型 UUID）、`instance`（OPC UA 实例 UUID）及 `nodes`。每个点位包含 `id`、`identifier` 和按序号排序的精确 `group`，例如 `A+B`。

将本目录的 `compose.hvac-observed.yml` 随版本复制到 local16 的 `compose.yaml` 旁。在主文件的 `services` 中保留以下服务，并将 `<版本和提交>` 换成此发布的实际平台镜像标签。升级旧部署时用该段替换原服务定义，只保留点位配置文件挂载。

```yaml
  hvac-observed-publisher:
    image: digitaltwin/platform-server:<版本和提交>
    extends:
      file: ./compose.hvac-observed.yml
      service: hvac-observed-publisher
```

在部署目录运行 `docker compose config --quiet` 和 `docker compose up -d --no-deps --force-recreate hvac-observed-publisher`。用 `docker compose exec -T hvac-observed-publisher cat /tmp/hvac-observed-status.json` 查看本轮实测时刻、模型、写值数与各组合的 P50 分钟数，并通过原生 OPC UA 客户端核对值、质量与源时间戳。每个目标变量由一个发布器写入，正式推荐和正式组合沿用原发布配置。
