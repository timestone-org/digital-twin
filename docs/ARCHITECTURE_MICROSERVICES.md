# 服务架构

> 后端由 **8 个服务代码单元**构成，连同边缘网关共 **12 个部署单元**（含可选层级图服务）。本文定义它们各自的边界、通信方式与数据所有权。
> 每条约束的理由见 [`adr/`](adr/)；代码结构见 [`agents/project-structure-python.md`](agents/project-structure-python.md)；镜像构建见 [`agents/docker-build.md`](agents/docker-build.md)。

---

## 1. 划分服务的判据

一个东西配不配单独成为服务，看**四条运行时边界**。命中两条以上才拆：

| 判据 | 问的问题 |
|---|---|
| 网络位置 | 它必须部署在别的服务到不了的网段吗？ |
| 扩缩维度 | 它按什么扩？QPS / 连接数 / 硬件分片 / 队列深度 / CPU 核 |
| 故障爆炸半径 | 它挂掉或吃满内存时，不该拖累谁？ |
| 变更节奏 | 它的发布需要独立于其它部分吗？ |

**不构成拆分理由**：目录大、业务域不同、"看起来该独立"。按业务域拆出来的 CRUD 服务只会把一次进程内查询换成一次跨网络往返，外加一套迁移、CI、镜像与告警。

按判据逐项过一遍系统里的成分：

| 成分 | 网络位置 | 扩缩维度 | 爆炸半径 | 结论 |
|---|---|---|---|---|
| OPC UA 连接、订阅、采样、归档 | **工控网** | PLC 分片，单活 | 高：重复会话击穿 PLC 会话上限 | 独立服务 |
| 对上位系统暴露 opc.tcp 端点 | 独占宿主机端口段 | 不水平扩，单活 | 中：重启期间端点整体不可用 | 独立服务 |
| 报告渲染 / 台账重算回填 / 建模训练 / 3D 模型压缩 | 无 | 队列深度、CPU 核 | 高：OOM 拖垮 API | 独立进程角色 |
| 大屏实时发布 | 无 | 活跃大屏数 | 中 | 独立进程角色 |
| WebSocket 连接与扇出 | 无 | 连接数 | 中 | 独立服务 |
| 认证与授权判定 | 无 | QPS，且是全站前置 | 高：挂了全站不可用 | 独立服务 |
| 组态大屏 / 点位配置 / 台账 / 报告 / 素材的查询与 CRUD | 无 | QPS | 低 | 同一个无状态 API 服务 |

**代码单元 ≠ 部署单元**，这是本架构的核心。一个 `services/<svc>/` 目录可以按角色跑出多个进程，各有独立的扩缩策略与资源画像。扩缩与故障隔离在部署层解决，不必在代码层再切一刀。

---

## 2. 服务清单

### 2.1 代码单元（`server/services/*`，8 个）

| 服务 | 职责 | 对外前缀 | 端口 |
|---|---|---|---|
| `auth-server` | 认证、RBAC 权限判定、路由规则、边缘鉴权端点 `/verify` | `/api/v1/auth` | 8004 |
| `platform-server` | 组态大屏、点位配置、数据台账、报告、AI 建模、素材、运行参数 | `/api/v1/platform` | 8005 |
| `collector-server` | 连接 PLC、订阅、采样、写快照与历史 | 无业务面（仅探针） | 8007 |
| `opcua-server` | 对上位系统暴露 opc.tcp 端点，托管多个 OPC UA 服务器实例 | `/api/v1/opcua` | 8008 |
| `realtime-hub` | WebSocket 连接与订阅、服务→客户端扇出、通知 | `/api/v1/realtime` | 8000 |
| `ai-assistant` | 技能驱动的对话式助手：按页面装技能、点位召回、改画布的工具下发到浏览器 | `/api/v1/assistant` | 8006 |
| `knowledge-server` | 知识库：可插拔的知识来源与文档解析、切块与嵌入、混合检索与 AgenticRAG 编排 | `/api/v1/knowledge` | 8009 |
| `hierarchy-server` | 可选的计量层级图项目、版本与图文档校验 | `/api/v1/hierarchy` | 8010 |

### 2.2 部署单元（12 个，含可选服务）

名称对应[含 AI 编排](../docker/compose.yml)。表中扩缩策略描述可采用的部署方式，Compose 默认不创建 HPA，也不会自动为采集器启动热备。一次性作业和外部存储不计入应用单元。

| # | 部署单元 | 代码单元 | 角色 | 副本策略 |
|---|---|---|---|---|
| 1 | `edge-gateway` | `docker/nginx` | — | 边缘，1–2 |
| 2 | `auth-server` | auth-server | api | HPA（QPS） |
| 3 | `realtime-hub` | realtime-hub | hub | 按连接数 |
| 4 | `collector-server` | collector-server | collector | **单活，可另启热备**（Redis 租约竞选） |
| 5 | `opcua-server` | opcua-server | api | **单活无热备**（`replicas: 1`，端口独占，不做租约竞选，见 [ADR-0006](adr/0006-opcua服务端独立成代码单元.md)） |
| 6 | `platform-server` | platform-server | `api` | HPA（QPS），**完全无状态** |
| 7 | `platform-worker` | platform-server | `worker` | HPA（队列深度） |
| 8 | `platform-publisher` | platform-server | `publisher` | **单活**（租约） |
| 9 | `ai-assistant` | ai-assistant | api | HPA |
| 10 | `knowledge-server` | knowledge-server | `api` | HPA（QPS），**完全无状态** |
| 11 | `knowledge-worker` | knowledge-server | `worker` | HPA（队列深度） |
| 12 | `hierarchy-server` | hierarchy-server | `api` | 可选安装，按 QPS 扩缩 |
| — | `database-migrate` | server/deploy | one-shot | 启动前按属主执行迁移和种子 |

同一服务的多个角色复用镜像，每个进程只选一个角色。平台通过 `PLATFORM_APP_ROLE` 选择 `api`、`worker` 或 `publisher`，知识库通过 `KNOWLEDGE_APP_ROLE` 选择 `api` 或 `worker`。见[平台入口](../server/services/platform-server/src/platform_server/__main__.py)与[迁移调度](adr/0058-数据库迁移由单一部署作业调度.md)。

---

## 3. 各服务的边界

### 3.1 `edge-gateway`

浏览器和第三方 HTTP 客户端的入口。默认 [Nginx 模板](../docker/nginx/nginx.conf.template) 监听 HTTP，HTTPS 部署需配置 TLS 终结。网关负责反向代理、前置鉴权、限流、静态资源与对象存储代理。原生 `opc.tcp` 直连实例端口。

它**不做**：业务逻辑、数据聚合、协议转换。任何需要读库才能回答的问题都不属于边缘。

### 3.2 `auth-server`

签发与校验令牌、维护用户与角色、维护权限码目录、维护路由规则表，并对边缘暴露 `/verify`。

`/verify` 的口径是硬约束：**先认证、再查规则**。"查不到权限码"绝不等于"匿名放行"——这条必须有专门的测试锁死（见 [`agents/testing-standard-python.md`](agents/testing-standard-python.md) §7.1）。

### 3.3 `collector-server`

采集器独占现场连接，按计划订阅或轮询，写 Redis 快照和 TimescaleDB 归档。OPC UA、只读 Modbus TCP 和只读 HTTP JSON 的能力边界见[采集设计](COLLECT_DESIGN.md)。

采集器通过平台内部 HTTP 接口拉取全量计划，在内存中比较版本。平台用 Redis 通知变更，并经命令总线请求采集器执行浏览、测试与支持的读写操作。

### 3.4 `platform-server`

[业务模块](../server/services/platform-server/src/platform_server/apps/)按功能组织。采集配置在 `collect`，以便删除点位时检查大屏和台账引用。对上位机开放的 OPC UA 实例与节点归独立的 opcua-server。

| 角色 | 主要职责 |
|---|---|
| [api](../server/services/platform-server/src/platform_server/app.py) | HTTP 业务接口、在线推理、模型供应商目录及平台 MCP |
| [worker](../server/services/platform-server/src/platform_server/worker.py) | 台账采集与重算、报告生成、工作流训练、素材压缩、点位语义索引、空调事件抽取与预测下发。定时任务按各自的租约或认领机制执行 |
| [publisher](../server/services/platform-server/src/platform_server/publisher.py) | 持租约对账主题，按订阅向实时通道推送大屏和采集页面的点位读数 |

### 3.5 `realtime-hub`

管理 WebSocket 连接与订阅关系，把其它服务推来的消息按订阅扇出给客户端。

**它不读任何业务表。** 它认识的是"连接、用户、主题、载荷"，不认识大屏、点位或台账。大屏实时发布器因此不放在这里——那需要读绑定表并按绑定计划求值，会让通道服务重新长出业务知识。

对外只有两类接口：客户端的 WebSocket 端点（带鉴权），以及服务端的推送端点（服务级密钥，不是用户权限码——权限码挂在人身上，而这里要挡的正是"任何人"）。

### 3.6 `opcua-server`

对上位系统（SCADA、MES）暴露 `opc.tcp` 端点的**发布面**。方向与 `collector-server` 相反：那里本平台是 OPC UA 客户端，主动去连 PLC；这里本平台是 OPC UA 服务端，被上位机连。两者共用协议，不共用运行时，也不共用数据。

一期是纯人造数据：节点值由 `/api/v1/opcua` 管理面写入，上位机也可反向写值。**它不桥接内部点位**——把采集快照映射成 OPC UA 节点会让它依赖采集运行时，那条路留插件点不实现。

单进程内托管多个实例，每个实例一个 `opc.tcp` 端口，从固定端口池（默认 `4840`–`4859`）分配。**端口池是部署期常量**，由容器端口段映射决定，运行期开不出池外的新端口——池满即**响亮失败**，不许静默降级成一个"显示运行中但连不上"的实例。副本固定为 1 且不做租约竞选，理由见 [ADR-0006](adr/0006-opcua服务端独立成代码单元.md)。

**它的 `opc.tcp` 端口不经 edge-gateway。** 边缘只有 http block，转不了二进制 TCP；这段流量的安全完全由 OPC UA 自身的 SecurityPolicy 与身份令牌承担。只有 `/api/v1/opcua` 的 HTTP 管理面走边缘。

明确**不做**：OPC UA PubSub、GDS（全局发现服务）、Issued Token 身份令牌。

### 3.7 `ai-assistant`

对话式助手。它是**纯消费方**：经 HTTP 调 platform 取业务数据、调 auth 校验身份，不直连任何其它服务的数据库。

### 3.8 `knowledge-server`

知识库拥有来源、文档、块、向量和对话。API 处理检索、对话和来源同步，按用户权限读取平台数据并登记快照。worker 根据已登记的对象执行摄取、解析、嵌入和整库重嵌。详见[来源版本与解绑](../server/services/knowledge-server/docs/adr/0003-来源记录显式解绑并保留历史文档.md)。

它与 `ai-assistant` 共用 `server/domain/llmcore/` 的模型与对话机制，但**两者互不
import、知识库也不回调助手**；助手只经知识库的受保护 HTTP 面使用检索能力。设计见
[KNOWLEDGE_BASE_DESIGN](KNOWLEDGE_BASE_DESIGN.md)。

---

## 4. 代码结构

`server/` 分三层，依赖方向严格单向 `services → domain → lib`：

```
server/
├── lib/          ← 通用基础设施，零项目名词
├── domain/       ← 领域共享包，可含项目名词，不含 ORM 模型
├── deploy/       ← 迁移作业
└── services/     ← 服务代码单元
```

`domain/*` 的入场券极窄：**必须已经有 ≥ 2 个服务真实消费它**。"将来可能共用"不构成理由——先放在使用它的那个服务里，第二个消费方出现时再抽。

当前共享包：

| 包 | 内容 | 消费方 |
|---|---|---|
| `domain/timeseries` | 点位历史宽表的 DDL 契约、值编解码、`node_key` 拆分口径 | collector（写）、platform（读） |
| `domain/collectwire` | 采集计划、命令、快照与运行态的跨进程线形 | collector、platform |
| `domain/llmcore` | 模型调用与产品无关的对话机制 | ai-assistant、knowledge、platform（点位语义索引） |

完整约束见 [ADR-0004](adr/0004-server分三层且domain承载领域共享包.md)，结构闸见 [`agents/project-structure-python.md`](agents/project-structure-python.md) §7。

---

## 5. 数据所有权

一个 database，每个服务独占一个 schema：

| schema | 内容 | 属主 |
|---|---|---|
| `auth` | 用户、角色、权限码、路由规则、API 密钥 | auth-server |
| `opcua` | 服务器实例、地址空间节点与类型、实例凭据与信任证书 | opcua-server |
| `realtime` | 主题声明、订阅、公开授权 | realtime-hub |
| `assistant` | 会话、消息、回合步骤、长期记忆 | ai-assistant |
| `platform` | 大屏、绑定、项目、模板、素材、点位配置、台账、报告、建模 | platform-server |
| `collect` | 点位历史、采集运行态 | collector-server |
| `hierarchy` | 层级图项目与最近 50 个保存版本 | hierarchy-server |
| `knowledge` | 知识库、来源、文档、块、向量与对话 | knowledge-server |

口径是 **写独占、读放行**：一张表只有一个属主，只有属主能写、只有属主管迁移；跨 schema 读取应由独立只读数据库角色授权。默认编排共用业务账号，当前只读连接池和事务限制与数据库角色授权的区别见 [ADR-0003 部署核对](adr/0003-一库多schema且写独占读放行.md#部署核对)。

三条禁令保住将来分库的可能：**禁止跨 schema JOIN、禁止跨 schema 外键、禁止跨 schema 事务。** 做到这三条，任何一个 schema 都能整体搬到独立实例，只改连接串。

理由与例外见 [ADR-0003](adr/0003-一库多schema且写独占读放行.md)。

---

## 6. 跨服务通信

| 场景 | 机制 | 说明 |
|---|---|---|
| 客户端 → 网关 | HTTP、WebSocket | 受保护 HTTP 接口核验签名身份。实时连接由 hub 校验子协议凭据，公开大屏使用票据 |
| 边缘 → auth-server | `auth_request` 子请求 | 受保护请求访问 `/internal/v1/verify` |
| collector → platform | 内部 HTTP 拉取采集计划 | 平台通过 Redis 通知计划变化 |
| platform → collector | Redis 命令总线与应答 | 采集器无业务 HTTP 面。平台读取快照与归档 |
| platform → opcua-server | 内部 HTTP | 校验预测点位、批量写入并读取逐项回执 |
| 推送方 → realtime-hub | 内部 HTTP | 登记主题和授权，推送消息 |
| ai-assistant、knowledge → platform | 业务 HTTP 与内部 HTTP | 业务请求带用户身份，模型目录和短期凭据使用服务鉴权 |
| ai-assistant → knowledge | 受保护的 HTTP 接口 | 按用户权限检索和读取原文 |
| 服务 → 自己的重任务 | Redis Stream + consumer group | 入队与消费分属 `api` 与 `worker` 角色 |

**不允许**的通信：任何服务直连另一个服务的 schema 做写入；任何两个服务之间的双向同步 RPC（会形成分布式死锁与循环等待）。

---

## 7. 部署形态

`collector` 与其余服务同集群。跨网段靠**宿主机多网卡**（外网 + 工控网），不靠服务拆分。由此产生两条硬约束：

- collector 必须**调度到有工控网卡的节点**：K8s 用 `nodeSelector`，compose 用固定宿主机。
- collector 的容器网络必须能路由到工控网段（host network、macvlan，或宿主机侧静态路由）。这是节点级配置，属部署前置条件，不是应用配置——写进部署手册，并在 collector 启动时做一次可达性自检，对支持启动探测的来源，连接失败记录 `plant_unreachable`。单个来源不可达不会直接终止进程，见[启动探测](../server/services/collector-server/src/collector_server/app.py)。

`platform-worker` 需要单独一档资源画像（训练、渲染、几何处理都吃 CPU 与内存）。其余服务无特殊调度约束。

---

## 8. 启动与验证

存储就绪后先运行迁移作业，成功后再启动应用。已有环境先核对各服务的兼容与回滚要求。具体依赖由 [Compose](../docker/compose.yml) 声明，操作见 [Docker 部署指南](../docker/README.md) 与 [Windows 手册](DEPLOY_WINDOWS_NSSM.md)。

验收时分别检查网关鉴权、服务就绪、采集会话、实时订阅及后台任务。采集器就绪只说明可参与工作，当前主副本与数据源在线状态需单独核实。

## 9. 什么情况下重新审视这份划分

按业务域进一步拆分（dashboard / dataset / report / modeling 各自独立）**不在计划内**：它们的查询与 CRUD 面共享领域模型，拆开只买到跨服务 JOIN。

`opcua-server` 的独立不属于此列：它划的是**网络形态**——对外开放非 HTTP 监听端口且必须单活，判据见 §1 与 [ADR-0006](adr/0006-opcua服务端独立成代码单元.md)。

满足以下任意两条时重新评估：

- 某个模块的发布被另一个模块堵住 ≥ 2 次；
- 团队分成了按域负责的独立小组；
- 某个模块的资源画像极端到必须单独调度；
- `platform-server` 的模块间 import 计数持续上升，白名单闸频繁被要求放宽。

在此之前，platform 内部靠 `apps/<feature>/` 的模块边界与**跨模块 import 白名单闸**维持可拆分性——真要拆时，拆分动作应当只是把目录搬走。

## 可选层级图服务

层级图拥有独立安装、发布和故障隔离边界，不读写平台表。独立代码单元的取舍见
[ADR-0059](adr/0059-层级图作为可选独立数据属主.md)，功能与验收见 [层级图设计](HIERARCHY_DESIGN.md)。
