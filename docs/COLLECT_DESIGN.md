# 数据采集与归档 — 设计

> 采集运行时在 `collector-server`，配置面在 `platform-server/apps/collect`（[ADR-0001](adr/0001-采集运行时独立成服务而配置面留在平台.md)）。
> 多协议通过驱动适配，归档使用统一的采样格式。
> 已实现 OPC UA、只读 Modbus TCP 与 HTTP JSON；PLC 直连边界见 ADR-0056 与
> [PLC_COLLECTION.md](PLC_COLLECTION.md)。
> HTTP 接口的接入步骤与运行时允许清单见 [HTTP_COLLECT_GUIDE.md](HTTP_COLLECT_GUIDE.md)。

---

## 1. 通用语言

| 词 | 指什么 | 不要叫成 |
|---|---|---|
| **数据源**（source） | 一个可连接的现场端点：协议 + 地址 + 凭据 | ~~服务器~~（`opcua-server` 已经占用了"服务端"这个词，方向相反） |
| **点位**（point） | 数据源下的一个测点 | ~~节点~~（大屏那边的 node 是画布节点） |
| **采集计划**（plan） | 下发给 collector 的全量配置：数据源 + 点位 + 采样参数 | |
| **驱动**（driver） | 一种协议的实现 | ~~适配器~~（前端取数那侧才叫 provider） |
| **快照**（snapshot） | 点位的当前值，在 Redis | |
| **归档**（archive） | 点位的历史值，在 TimescaleDB | |

⚠ `opcua-server` 与 `collector-server` 方向相反：前者本平台是**服务端**，被上位机连；
后者本平台是**客户端**，去连 PLC。两者共用协议名，不共用任何代码、表或运行时。

---

## 2. 点位的身份：`node_key`

```
node_key = "{source_id}:{point_code}"
```

- `source_id` 是数据源的 UUIDv7（无冒号，所以按**第一个冒号**切分）。
- `point_code` 是用户在该数据源下指定的稳定标识（如 `outlet_temp`），`(source_id, point_code)` 唯一。
- 点位编码去首尾空白后为 1–64 个可见 ASCII 字符，支持 `#`、`=`、`;`、括号、斜杠等现场符号；
  不接受空白、控制字符或冒号，保持现有前端身份解析的兼容边界。数据源编码继续使用
  字母数字开头的 `. _ -` 标识规则。

**`point_code` 不是协议寻址串。** 协议寻址串是点位的 `address` 字段（OPC UA 的 `ns=2;s=Temp1`、
Modbus 的 `holding:0:uint16`、HTTP 的 `/data/items/0/temperature`），它是**可改的配置**；`point_code` 是**不可改的身份**。

这条区分是整个设计的支点，理由有三：

1. **换协议不断历史。** 同一个物理测点从 OPC UA 改走 Modbus，只改 `address`，
   历史曲线是连续的一条。若按参考实现用原始 NodeId 做键，这条曲线会断成两段而没人察觉。
2. **归档表的压缩靠它。** `compress_segmentby = 'source_id, point_code'` 是存储设计的支点
   （实测 21.56× 压缩，且按点位删除退化成丢弃整段而不解压）。段键必须稳定，
   否则改一次地址就在压缩段里裂出一个新序列。
3. **Agent 能寻址。** AI Agent 说"把这块卡绑到 1 号机出口温度"，它需要的是
   `1号机:outlet_temp` 这样可检索的名字，不是 `ns=2;s=PLC1.DB10.DBD24`。

改名等于换身份，因此**不提供改名接口**（也与 [database-standard](agents/database-standard.md) 的禁改名一致）。
需要改名时新建点位——历史归旧 `point_code`，这是诚实的。

---

## 3. `server/domain/timeseries/`

入场券成立：collector 写、platform 读，两个服务真实消费（[ADR-0004](adr/0004-server分三层且domain承载领域共享包.md)）。

包内只有**四件东西**，零 ORM 模型、零 CRUD、零 IO：

```python
# node_key.py
def compose_node_key(source_id: UUID, point_code: str) -> str
def split_node_key(node_key: str) -> tuple[UUID, str]      # 按第一个冒号切

# value.py —— 归档列的编解码，唯一真源
def split_value(value: object) -> tuple[float | None, str | None]
def read_value(value_num: float | None, value_text: str | None) -> object
# bool → 1.0/0.0（数字量才画得出趋势）；int/float → value_num；
# None → 两列皆 NULL（只留时刻与质量）；其余 → JSON 进 value_text

# quality.py
Quality = Literal["good", "uncertain", "bad"]   # 协议无关三档，驱动负责映射

# schema.py —— 宽表的列契约（给迁移与查询共同引用的常量，不是 DDL 执行器）
HISTORY_TABLE = "point_history"
HISTORY_COLUMNS = ("source_id", "point_code", "ts", "value_num", "value_text", "quality")
CHUNK_INTERVAL = timedelta(hours=6)
SEGMENT_BY = ("source_id", "point_code")
```

⚠ `domain` 不许含 ORM 模型，所以这里只有**列名常量与编解码**；建表的 DDL 在
collector-server 的迁移里，读侧的查询在 platform 里，两边引用同一份常量。
这样"列名改了而另一侧没改"会是 import 错误，不是运行期空结果。

---

## 4. `collector-server`

PLC 直连的只读与负载边界见 [PLC_COLLECTION.md](PLC_COLLECTION.md)：Modbus TCP
按数据源独立建会话，按点位周期调度、连续地址合批，并在进程级限制总在途请求数。
`COLLECT_PLC_READ_ENABLED` 默认关闭，现场目标须精确列入允许清单。 新建 Modbus 点位省略数据类型时按地址的解码类型填写；
显式填写须与解码类型相符。更新和 CSV 导入已有编码时，未提交的类型保持原值；
改变解码类型需同时更新数据类型。配置面在提交现场寻址校验前检查这两项，写入时再按锁定的记录核对。

端口 **8007**，schema **`collect`**，环境变量前缀 **`COLLECT_`**。HTTP 只提供 `/api/v1/collector/health` 与 `/api/v1/collector/ready` 两个探针。

### 4.1 驱动接口

完整签名见 [Driver 与 DriverCapabilities](../server/services/collector-server/src/collector_server/apps/collect/drivers/base.py)。`load_points` 登记点位编码和寻址串，返回可读点位数。按 `is_subscribe_supported`、`is_browse_supported`、`is_write_supported` 分别判断能力。大目录使用 `browse_page` 续读，并用 `release_browse` 释放未消费的游标。

```python
ValueSink = Callable[[str, object, int, Quality], None]     # (point_code, value, ts_ms, quality)
Sample = tuple[object, int, Quality]
```

四条硬约束：

- **`ValueSink` 必须是纯同步、零 `await`。** 它跑在协议库的回调里，两万个点位的回调里
  只要有一个 `await`，事件循环当场被压垮。参考实现在这里踩过，注释写死了这条。
- **`browse` 不支持时抛 `BrowseNotSupported`，不返回空列表。** 空列表与"这台设备确实没有点位"
  分不开，会让配置界面静默摆出一棵空树。
- **`capabilities.is_subscribe_supported` 为假时，运行时自动降级为轮询**，
  轮询循环由运行时提供，不由每个驱动各写一遍。
- **驱动内部就要把协议特有信息决断掉**：取哪个时间戳、状态码映射到哪一档，
  理由写在驱动里。管道侧只看得到干净的四元组，信息在哪一步丢的必须在驱动里查得到。

### 4.2 目录

```
apps/collect/
├── drivers/
│   ├── base.py          Driver 协议、Sample、BrowseItem、DriverCapabilities、异常
│   ├── registry.py      protocol -> 驱动工厂；新增协议只在这里加一行
│   ├── opcua/           OPC UA 驱动（asyncua 只许出现在这个目录里）
│   ├── http/            只读 HTTP JSON 驱动
│   └── modbus_tcp/      只读 PLC 驱动（pymodbus 只许出现在这个目录里）
├── runtime/
│   ├── supervisor.py    租约选主 + 计划比对 + 收敛（哪些连接该活着）
│   ├── session.py       单个数据源的一生：连→订阅/轮询→心跳→退避→拆
│   ├── sink.py          buffer/archive_buffer 的原子交换与定期落 Redis
│   └── poller.py        is_subscribe_supported 为假时的通用轮询循环
├── archive/
│   ├── buffer.py        Redis Stream 生产端
│   └── writer.py        Stream → TimescaleDB，先写库成功再 XDEL
├── plan/
│   ├── client.py        从 platform 拉全量计划（HTTP，5s 超时）
│   └── store.py         本地缓存 + 版本比对
├── bus/consumer.py      命令总线消费端（浏览、证书发现、读与写）
└── models/             collect schema 的模型，迁移在服务根目录 migrations/
```

**`asyncua` 只许出现在 `drivers/opcua/` 下**，由结构闸守住——这是"协议知识不外泄"这条
唯一可机器执行的表述。

### 4.3 数据流

OPC UA 创建监视项前先登记点位映射，同一个 NodeId 可分发给多个点位编码。
订阅确认前的通知先暂存，只放行成功订阅的点位，避免被拒别名误入快照。
订阅成功后，每个成功订阅的点位都至少主动读取一次，每批最多 100 个，沿用单次
读请求的超时预算。启动、重连和新增点位均走这条路径，值始终不变也能进入快照与归档。
补读期间收到的订阅通知优先，点位重新登记也会使旧补读失效；某批补读失败只告警，
保留订阅并继续后续批次，不因补读失败重建整条会话。

点位连续坏质量满 30 秒后，会话心跳轮换直读这类点位，每个数据源每拍最多一批
100 个。直读返回有效好值且该点位的订阅仍处于同一段坏质量时，现有会话循环按退避
重连并重建该数据源的订阅。直读失败、仍为坏质量或订阅已经自行恢复时，保留原会话。
一次触发后至少间隔 120 秒才能再次触发，防止长期不一致时频繁断开整条数据源。

```
现场设备
  │ ① 协议回调（驱动内）
  ▼
ValueSink(point_code, value, ts_ms, quality)      ← 缝在这里，以下全部协议无关
  ├─→ ② buffer[point_code] = ...                  dict，同窗口内后值覆盖前值（快照是采样，不是事件流）
  └─→ ③ 归档准入：archive_enabled ∧ (首值 ∨ 心跳到期 ∨ 超死区 ∨ 值变了)
          archive_buffer.append(...)               list
          ③' 心跳补发：每秒扫一遍**在线且订阅着**的数据源，上一条归档已满一个
             archive_max_interval_ms 的点位，主动补一行「值还是这个」
  │
  ▼ ④ 每 COLLECT_FLUSH_INTERVAL_MS（默认 300ms）原子交换
  ├─→ ⑤ HSET collect:snapshot:{source_id}
  └─→ ⑥ XADD collect:archive:{source_id} MAXLEN ~ N
  │
  ▼ ⑦ 每 COLLECT_ARCHIVE_FLUSH_MS（默认 5000ms）
      XRANGE → INSERT ... ON CONFLICT DO NOTHING → XDEL
  ▼
TimescaleDB collect.point_history
```

**⑦ 的顺序不可交换**：必须先写库成功、再 `XDEL`。反过来会在库写失败时丢数据。
写库用 `ON CONFLICT (source_id, point_code, ts) DO NOTHING`，
把 Stream 的 at-least-once 提升成实际的 exactly-once。

**归档失败绝不许阻塞或抛进采集热路径**——每一处 Redis/DB 调用都是
`try/except → 记日志 → 返回`。采集断了是事故，归档断了是降级。

⚠ `archive_buffer` 是无界 list。参考实现在这里没有上限，flush 卡住就会无限涨。
本仓给它**显式上限**（`COLLECT_ARCHIVE_BUFFER_MAX`，默认 200 000 条），
超限丢最旧并**计数上报**——静默丢弃是参考实现里最难查的那类问题。

**③' 心跳是主动补的，不是等出来的。** ③ 里「心跳到期」那条准入只在驱动送来一条
读数时才判，而订阅**只在值变了才回调**：一个稳定的点位在 ③ 里永远等不到心跳，
库里就是几个月一行，台账按桶折算的每一档（`last` 也不例外）都取不到它。所以归档
缓冲每秒扫一遍 supervisor 报「在线且订阅着」的数据源，上一条归档已满一个
`archive_max_interval_ms` 的点位就主动补一行，值取该点位最近**见过**的读数
（死区吞掉的那点变化也算）。

- **时间戳落在「锚 + 整数个心跳」的网格上，不抄本地时钟。** 锚是最后一条实测归档
  读数的时刻与收到它的本地时刻。抄本地时钟有两处坑：设备时钟与本地有偏差时，心跳
  行会排到下一条实测读数之后，台账取末值取到的是陈值；「到期才发、发时取当下」
  会因扫描抖动一格比一格晚，隔一阵就整个跳过一个台账桶。网格保证**相邻两行间隔
  恰好一个心跳**，任何不窄于心跳的桶里都至少一行——台账周期必须 ≥ 心跳。
- **读数的时刻离本地此刻超过一个心跳，锚改用本地时钟。** 订阅的初值带的是上一次
  变化的时刻（可能是几天前），从它外推的心跳会整批落进过去、撞主键而静默丢掉。
- **掉线的数据源不补，且忘掉它「见过」的读数。** 重连之前谁也不知道现场的值还是
  不是这个；重连后订阅把初值重新推一遍，从那一条起再补。丢主拆掉会话之后同理——
  否则是一个非 leader 在造行。
- **轮询由实际读取触发周期归档。** 设备时间戳未达到归档间隔时，若本地已满归档间隔，
  以本次成功读取的时刻记录当前值。实际变化沿用设备时间戳。轮询停顿时留空缺。
- **开启或恢复归档时重建归档基线。** 在线订阅点位从最近一次有效观测启动归档，
  首行用开启后首次检查的时刻。轮询点位等下一次读取。归档关闭期间继续跟踪观测，
  掉线或订阅失效时清除观测。
- 停摆超过两个心跳只补最近一格，不倒着补：那段时间没人在看现场。

### 4.4 单活与计划

- 单活靠 Redis 租约（`collect:leader`，TTL 15s，renew-or-die）。每次抢到都换令牌。
  Redis 核对当前租约后原子写入、续期或清理快照和逐点位属主证明。证明绑定租约和
  原始 UTF-8 载荷的 SHA-256。丢主的快照窗口直接丢弃。
  **Redis 不可达一律判非 leader**（[runtime-resilience](agents/runtime-resilience.md) §6）。
- 计划由 platform 下发：collector 定期拉全量 + 订阅变更通知，**按版本号判断是否重拉**。
  不用增量消息——丢一条就永久错位。
- 数据源退出计划（停用或删除）时，**同一拍就删掉它的快照键**，不等 TTL 到期：
  留着的那一分钟里，大屏与配置页上它看起来还在实时刷新，而现场早已断开。
  清理由 sink 每拍按计划对账（不看会话拆没拆完），故删失败或错过一拍都会自愈；
  重新启用后的值由新建立的会话现产，点位清单则随计划从库里重新下发。
- **拿不到计划时空转并响亮告警，不许用过期缓存猜**（ADR-0001）。
  用错的计划采数据比不采更糟：它会写出看似正常的错误历史。
- 启动时对支持探测的来源做 TCP 自检，不可达记录 `plant_unreachable`。实际连接状态仍由采集会话上报（ARCHITECTURE §7）。

**滚动发布。** 先部署可空的运行态上报顺序列，再升级采集副本，确认旧采集写者全部
退出后再启用新平台发布器。旧二进制仍能用原来的三字段快照和运行态列，但它不会在
Redis 校验写入租约，也不会在 PostgreSQL 比较上报顺序。混跑期间旧进程迟到的快照写入
可能覆盖原始读数，属主证明不匹配时发布器会标陈旧。旧进程的运行态写入仍可能覆盖新进程。

新发布器遇到旧格式、无属主、无当前租约或属主不匹配的快照，会保留读数和采样时刻
并标记陈旧，直到取得新采集器在当前租约下上报的点位值。若只回滚采集器并保留新
发布器，旧采集器继续上报的读数也保持陈旧。需要恢复旧版实时展示行为时，先回滚
平台发布器再回滚采集器，运行态扩展列保留。

### 4.5 关停顺序

不是启动的逆序。先停收命令与计划通知，再拆轮询和订阅。快照尾窗在仍持有租约时
刷出，随后释放租约、停止快照循环并排干归档。

---

## 5. `platform-server/apps/collect`（配置面）

错误码领域号 **11**（点位与采集）。权限码 `collect:view` / `collect:operate` / `collect:manage`。

### 5.1 表（schema `platform`）

`collect_sources`：`id`、`name`、`code`（唯一）、`description`、`protocol`、`endpoint`、
`username`、`credential_enc`、`options_json`（协议特有连接参数）、`read_mode`、
`poll_interval_ms`、`is_enabled`、时间戳。

**凭据真实生效**：`credential_enc` 是 Fernet 密文（密钥由
`PLATFORM_COLLECT_CREDENTIAL_SECRET` 派生，缺失即拒绝启动）。计划构建时在
`/internal/` 端点**就地解密**，`username` / `password` 随计划走服务级密钥的内部
HTTP 下发——不经 Redis、不进日志、不进任何对外出参。解不开（换过密钥或一期的
"configured" 占位行）按未配置下发并响亮记日志：采集器匿名连接，连不上以 auth 类
错误暴露，重填一次口令即恢复。OPC UA 安全配置使用 `options_json` 的
`security_mode`、`security_policy` 和 `server_certificate_sha256`。驱动支持
`None / None`，以及使用 Anonymous 的 `Basic256Sha256 / SignAndEncrypt`。
后者的部署材料和证书更换流程见 [OPC UA 加密采集](#512-opc-ua-加密采集)。

`collect_points`：`id`、`source_id`、`code`、`name`、`address`、`data_type`、`unit`、
`sampling_interval_ms`、`deadband`、`archive_enabled`、`archive_max_interval_ms`、
`archive_retention_days`、时间戳。唯一约束 `uq_collect_points_source_id_code`。

**`protocol` 与 `read_mode` 用 CHECK 约束的字符串**，不用原生 ENUM（database-standard）。

### 5.1.1 HTTP JSON 数据源与多点位映射

`protocol="http"` 表示一个返回 JSON 的接口。源读取模式固定 `poll`，
`poll_interval_ms >= 1000`。同一次响应可映射成多个独立点位，每个点位保留原有
类型、单位、采样周期、死区、归档开关、归档心跳和保留期。

`options_json` 仍是字符串键值映射，结构由 `collectwire.http.HttpOptions`
校验；不新增 HTTP 专用快照、归档表或数据消费入口。

| 键 | 口径 |
|---|---|
| `method` | `GET`（默认）或 `POST`；POST 仅用于只读查询接口 |
| `auth_type` | `none`（默认）、`basic`、`digest`、`bearer`、`api_key`、`oauth2_client_credentials` |
| `auth_header` | API key 的请求头名称，默认 `X-API-Key`；密钥不放 URL |
| `headers_json` / `query_json` | JSON 字符串，内容为字符串键值对象；认证信息使用凭据字段 |
| `body_json` | JSON 字符串，仅 POST 可用；允许对象、数组或标量 |
| `timeout_s` | 默认 `5`，范围 `0 < timeout_s <= 10` |
| `max_response_bytes` | 默认 `1048576`，上限 `4194304` |
| `token_endpoint` / `scope` | OAuth 客户端凭据认证的令牌地址与可选范围 |

Basic/Digest 的用户名、OAuth 的 client_id 使用 `username`；对应密码、静态
Bearer、API key 和 OAuth client_secret 使用 `credential`，写入后以 Fernet 密文保存。
对外接口仅返回 `has_credential`。PATCH 不带 `credential` 表示保留，显式 `null`
表示清空；仍选需要密钥的认证方式时拒绝清空。API key 只允许请求头传递。
禁止 URL 的 userinfo/fragment、秘密 query 参数，以及在 headers/query/body 的
公开选项里绕过凭据入口保存常见认证秘密。

点位 `address` 使用 RFC 6901 JSON Pointer：`/data/items/0/temperature` 读取
数组第 0 项的温度，`/a~1b/~0key` 读取含 `/` 和 `~` 的对象键；`$` 代表响应根值。
一个接口返回 `{"data":{"temperature":23.5,"running":true}}` 时，可创建
`temperature` 点位（`address=/data/temperature`、`data_type=float`）与
`running` 点位（`address=/data/running`、`data_type=bool`）。数据离开驱动后
仍是统一四元组，现有大屏实时绑定、历史查询、台账聚合、报告与分析建模直接消费
这些点位的稳定身份。前端可从粘贴的 JSON 样例选择多个叶子并批量建点。

平台保存前验证配置与 Pointer 语法，不向上游发 HTTP。点位真实存在性仍经命令
总线由 collector 校验；未获取现场结论时保留 `unverified`。HTTP 数据源不提供
地址空间浏览和点位写值，这两类操作明确返回不支持。

### 5.1.2 OPC UA 加密采集

新建 OPC UA 数据源时，填写含端口的 Endpoint 后自动查找可用的匿名签名加密端点。
配置面通过 `POST /api/v1/platform/collect-sources:discover-certificate`（`collect:manage`）
委托当前租约持有者读取端点公开证书。请求体只包含 `endpoint`。成功回包提供
`sha256`、`certificate_der`（Base64 编码的公开叶证书）和 `application_uri`。
发现只到 GetEndpoints，不会生成或发送客户端证书。操作员通过可信渠道核验服务端指纹后，
点击「确认证书并保存」，启用数据源。采集计划生效后，采集器按
`Basic256Sha256 / SignAndEncrypt` 建立安全通道，用 Anonymous 激活会话。

#### 首次连接与现场信任

1. 采集器校验已保存的服务端证书、指纹、有效期、主机名和 Application URI。
   首次连接没有现成的应用身份时，采集器在本地自签一张有效期 365 天的
   [客户端应用证书](https://reference.opcfoundation.org/specs/OPC-10000-6/6.2.2)。
   同一部署的加密数据源、重连和重启共用这套身份。明文连接不触发签发。
2. 采集器在[安全通道握手](https://reference.opcfoundation.org/specs/OPC-10000-6/6.7.2.3)
   中出示公钥证书，私钥留在采集主机。若服务端尚未信任，首次连接可能被拒绝。
   在现场服务端查看待审批或已拒绝的客户端证书，核对 SHA-256 指纹后按现场流程信任。
   采集器收到 `BadCertificateUntrusted` 或 `BadSecurityChecksFailed` 时，
   会在数据源离线详情中提供本次客户端证书的指纹。后一个错误也应检查双方安全策略。
3. 服务端没有保留证书时，将下表中的 **client.der** 交给现场管理员导入。
   **不要发送 client.key.pem 或整个证书目录。** 采集器会按退避设置自动重连，
   连接成功后核对实时点位值。现场只接受 CA 签发的证书时，使用下方手工挂载方式。

| 部署方式 | 自动生成的公钥证书 |
|---|---|
| Docker 完整及无 AI 编排 | `collector-opcua-pki` 命名卷中的 `/var/lib/collector/opcua-pki/generated/client.der` |
| 原生进程 | 采集服务账号的 `~/.digitaltwin/collector-opcua-pki/generated/client.der` |
| 自定义目录 | `<COLLECT_OPCUA_PKI_DIR>/generated/client.der`，需预建目录并授予服务账号读写权限 |

Docker 下用部署时相同的编排和环境参数导出公钥证书，在采集主机核对指纹。

```sh
docker compose cp collector-server:/var/lib/collector/opcua-pki/generated/client.der ./collector-client.der
openssl dgst -sha256 ./collector-client.der
```

只在受保护的存储中备份这套身份，热备副本须共享同一套证书和私钥。丢失整个卷后会
生成新身份，需要重新审批。既有证书和私钥残缺、不配对或证书过期时，采集器报错，
不会自行替换。请在到期前安排换证。

#### 查看与下载客户端证书

具有 `collect:manage` 权限的账号从 OPC UA 采集页顶栏打开「客户端证书」。
平台通过 `POST /api/v1/platform/collect-sources:read-client-certificate` 委托
当前采集租约持有者读取已有公钥证书。命令 `read_client_certificate` 不带数据源、
端点或路径，不建立连接、不创建证书。采集器按建连时的顺序选择手工或自动生成的身份，
命令应答仅含 `certificate_der`（Base64 编码的 DER 证书，尚未生成时为 `null`）。

平台从该证书解析主体、签发者、应用 URI 和有效期，并计算 SHA-256 指纹。
前端从同一次响应下载 DER 文件，供现场管理员核验指纹后导入受信任客户端列表。
尚无证书时成功响应的 `data` 为 `null`，页面提示首次加密连接步骤。
证书无效和采集器不可达分别返回 502、503。发布时先更新采集器，再更新平台和前端。

#### 手工挂载

目录根部的 `client.der` 和 `client.key.pem` 优先于自动生成的身份。已在页面确认并保存
服务端证书时，可以省去下方获取和挂载服务端叶证书的操作。仅手填指纹时必须提供
`trusted/<指纹>.der`。

1. 从现场管理员处取得并核验 AVEVA 服务端的 OPC UA **应用叶证书**。若拿到的是
   PEM，用 `openssl x509 -in aveva.pem -outform DER -out aveva.der` 转成 DER；
   用 `openssl dgst -sha256 aveva.der` 计算 64 位十六进制指纹。
2. 在采集器的证书目录放置 `client.der` 和 `client.key.pem`。两者为同一套
   OPC UA 客户端应用身份，证书为 DER，私钥为未加密的 RSA PEM（至少 2048 位），
   证书 SAN 含一个 Application URI。将 **client.der 公钥证书**加入 AVEVA 的
   受信任客户端应用证书列表。将 AVEVA 叶证书保存为
   `trusted/<64位小写SHA-256指纹>.der`。采集器校验指纹、有效期、证书 SAN 中的
   Endpoint 主机名和服务端 Application URI。

   现场允许自签名客户端证书时，可在采集主机的证书目录生成一套应用身份。
   将 `collector-host` 替换为采集进程使用的主机名。

   ```sh
   umask 077
   openssl req -x509 -newkey rsa:2048 -noenc -sha256 -days 365 \
     -subj '/O=DigitalTwin/CN=DigitalTwin Collector' \
     -addext 'subjectAltName=URI:urn:collector-host:DigitalTwin:Collector,DNS:collector-host' \
     -addext 'basicConstraints=critical,CA:FALSE' \
     -addext 'keyUsage=critical,digitalSignature,nonRepudiation,keyEncipherment,dataEncipherment,keyCertSign' \
     -addext 'extendedKeyUsage=clientAuth' \
     -keyout client.key.pem -outform DER -out client.der
   ```

3. Docker 部署时将 `COLLECT_OPCUA_PKI_HOST_DIR` 设为宿主机证书目录的绝对路径，
   确保容器 UID 10001 能读取文件，并把只读的
   [证书挂载编排](../docker/compose.collector-opcua.yml) 叠加在当前应用编排上。
   例如，从 `docker/` 目录执行：

   ```sh
   docker compose -f compose.yml -f compose.collector-opcua.yml up -d collector-server
   ```

   无 AI 部署用 `compose.without_ai.yml`、保留现有的 `--env-file` 参数。
   原生部署设置 `COLLECT_OPCUA_PKI_DIR` 为证书目录路径。采集器热备副本使用
   同一套证书和私钥，私钥只授予采集进程和证书管理员读取权限。
4. 在「OPC UA 数据源」填写现场 Endpoint，选择安全模式 `SignAndEncrypt`、
   安全策略 `Basic256Sha256`，填入服务端证书指纹。用户身份采用 Anonymous。
   保存并启用数据源后，测试连接、浏览地址并核对采集值。

服务端证书更换时，先登记新叶证书，在 AVEVA 切换后将数据源指纹改为新值并重连。
采集器应用证书更换时，先把新公钥证书加入 AVEVA 信任列表，再替换本地配对的证书和
私钥并重连。确认新会话正常后，可移除旧的信任条目。采集器在每次建连时读取证书。

### 5.2 接口

```
GET    /api/v1/platform/collect-sources                  分页
POST   /api/v1/platform/collect-sources                  Idempotency-Key
GET    /api/v1/platform/collect-sources/{id}
PATCH  /api/v1/platform/collect-sources/{id}
DELETE /api/v1/platform/collect-sources/{id}?force=     force 连点位一起删（CASCADE）
POST   /api/v1/platform/collect-sources/{id}:test        连通性测试（走命令总线）
POST   /api/v1/platform/collect-sources/{id}:browse      地址空间浏览一页（默认 200、最大 500 条，10s 超时）
POST   /api/v1/platform/collect-sources/{id}:browse-subtree  有界遍历子树（最多 2000 节点，15s 超时）

GET    /api/v1/platform/collect-points?source_id=&q=&code=&status= 分页 + 搜索 + 全量状态筛选
POST   /api/v1/platform/collect-points                   支持批量
POST   /api/v1/platform/collect-points:import             按源与编码新增或更新，空白保留
PATCH  /api/v1/platform/collect-points/{id}
DELETE /api/v1/platform/collect-points/{id}?force=      force 跳过绑定守卫（引用失效）
POST   /api/v1/platform/collect-points:batch-delete      批量删点，整批全删或全不删
POST   /api/v1/platform/collect-points/{id}:write        下发写值，必须带 Idempotency-Key

GET    /api/v1/platform/collect-runtime-params            采集/归档两组运行参数目录与取值
PUT    /api/v1/platform/collect-runtime-params/{section}  写覆盖值（写完通知计划变更）
POST   /api/v1/platform/collect-runtime-params/{section}:reset  整组恢复默认

GET    /api/v1/platform/point-histories?node_keys=&range_start=&range_end=&limit=&after=   游标分页
GET    /api/v1/platform/point-histories/latest?node_key=   单个点位保留的最近原始归档，按采样时刻倒序取一条
POST   /api/v1/platform/point-histories:aggregate         分桶聚合，回 is_truncated

GET    /internal/v1/platform/collect-plan                collector 拉计划，服务级密钥
```

点位详情分别展示源的最后上报状态、实时通道观察到的最近有效采样和归档库实际保留的最近一行。
数值点位的「在趋势分析中比较」带入详情已查询的 UTC 窗口、桶宽和统计方式。
趋势页按原点位记录 ID 与点位身份重新读取配置并预选，可追加其他点位。关闭当前归档后仍可比较保留的历史数据。
陈旧快照、空值、错误或异常质量不会推进有效采样时间。单点最新归档沿用 `collect:view`，
按 `(source_id, point_code)` 精确查询并取最大采样时刻，保留布尔、文本、零值和质量。
设备给出的源时刻可能早于配置创建时间，因此这项单点查询不使用浏览器时间窗；多点历史查询继续要求起止时刻。

点位列表的 `status` 是可选白名单参数，默认 `all`。`code` 按原编码区分大小写，和
`source_id` 一起可定位一个点位。`q` 仍按名称和编码模糊匹配，所有已提供的条件共同
限定结果。**先筛选全部候选点位，再分页**，`total` 是全部匹配数。

| `status` | 查询口径 |
|---|---|
| `all` | 全部配置点位，不读取运行态或快照 |
| `abnormal` | 全部非正常点位：无快照、质量为 `bad` / `uncertain`，或所属源运行态不是 `online` |
| `waiting` | 无有效快照，尚未上报或快照已失效 |
| `stale` | 有快照，但所属源运行态非 `online`，或读数属主未能确认是当前租约持有者 |
| `good` | 有当前租约持有者上报的快照、质量为 `good`，且所属源运行态为 `online` |

状态筛选只读取现有配置、collector 运行态和 Redis 快照，不发起现场连接。
候选点位和快照按有界批次读取；每批结束配置库只读事务后才读取旁路信息，
只保留返回页及匹配计数，不因页大小或批大小截断查询范围。整个查询有超时预算；
依赖不可用时明确报告查询失败，不将其当成“零个异常”或缺失快照。
**采样时刻旧不等于陈旧**：订阅点位值不变时可以长期没有新采样，查询不按
`timestampMs` 年龄判断状态。

**地址空间按页浏览。** `:browse` 接收 `parent`、`limit`（默认 200，最大 500）和
可空 `continuation_token`，返回 `items`、可空 `continuation_token`、`has_more`。
collector 直接调用 OPC UA Browse/BrowseNext，每页只为本页变量读取 DataType。
游标是绑定数据源、父节点、页大小及现场会话的随机不透明标识；只能消费一次，失效
返回明确的 409 并提示刷新。每个数据源最多保留 32 个游标，空闲 60 秒后自动归还设备续读点，
断开会话时全部释放。若设备忽略原生页大小，仅兼容缓存原始引用描述；每源所有缓存
总计最多 20000 条，超限明确报告而不把整个文件夹送到页面。界面逐页加载并使用虚拟列表，
切换数据源、刷新或关闭浏览时取消旧请求，过期结果不能覆盖当前页面。

新前端始终显式发送 `limit`，包括首请求和续页。旧 HTTP 或命令请求未声明分页时，
仅在目录完整且未超过预算时成功；存在续页就释放游标并明确提示升级客户端，绝不
将首 200 条伪装为整个目录。新平台对旧采集器返回的超预算响应同样明确拒绝。
滚动升级顺序及此项显式降级的取舍见 [ADR-0060](adr/0060-采集地址浏览显式分页并拒绝静默截断.md)。

**勾一个上层节点时，递归在采集侧做**（`:browse-subtree`）。遍历复用相同分页能力，
按寻址串去重，结果平铺并带 `parent`。整个请求最多返回 2000 个节点，同时受发起方
绝对墙钟约束（`PLATFORM_COLLECT_SUBTREE_TIMEOUT_S`，采集侧留 500ms 余量编码应答）。
达到节点或时间预算时设置 `is_truncated` 并释放剩余续读点；界面必须明确显示只加载了
部分节点，不把部分结果当作整个通道，也不自动发起无限续读。较大范围应分文件夹选择
或通过点表导入。

⚠ 这一趟会**占住采集副本的命令循环**（消费端一次只处理一条）：走子树期间，
同一副本上的写值与连通性测试要排队。预算因此不能无限放大，且整条链必须逐级
收窄——采集侧墙钟 < platform 预算 < 浏览器请求预算 < 边缘的
`proxy_read_timeout`。

**数据源出参带两件旁路信息**（没有为它们另开端点：界面每次都要，另开一个就是
每列一行多一次往返）：

- `runtime`：采集**运行态**，跨 schema 只读 collector 写的 `collect.collect_source_states`。
  取值 `online` / `connecting` / `offline`，外加平台侧的 `unknown`（采集侧还没写过
  这一行，通常意味着 collector 没起来）。⚠ 它与 `is_enabled` 不是一回事：前者是
  「配置说它该采」，后者是「它此刻真在采吗」，合成一个状态灯是现场最常见的误判。
  ⚠ 读不到时降级为 `unknown` 而不是让整页 503——collector 没起来时配置本身照样
  要能看、能改。
- `live_point_limit`：兼容既有读者的实时覆盖数量（见 §9），等于该源的
  `point_count`。实时发布覆盖全部已配置点位，不设数据源点位总数上限。

三条口径：

- **时序集合一律游标分页。** 页码分页在持续写入的表上会静默重复与漏行。
- **删除点位前检查大屏绑定和台账点位汇总列**，有引用就 `409`，批量删除时整批保留。
  单删提示列出大屏，并给出台账列数量；批删提示给出受阻的点位及每个点位的引用计数。
  守卫与两类引用在同一服务、同一数据库（ADR-0001）。经界面二次确认可显式使用
  `force=true`（批量接口为 `is_forced=true`）强删。强删保留引用配置与已存历史，
  依赖该点位的读数会受影响。台账新建引用或换绑与非强制点位删除按点位身份共用事务锁。
  先绑后删时删除返回冲突；先删后绑时仍可为尚未入库的点位身份配置台账。
  点位身份解析统一处理 UUID 写法，保留点位编码的大小写和内部冒号。
  数据源强删连点位一起（外键 CASCADE）。
- **采集/归档运行参数**复用 `apps/runtime_params` 的目录与覆盖表，但挂在
  `collect-runtime-params` 前缀下：写码是 `collect:manage` 不是 `dashboard:edit`，
  而闸 2 的静态声明挂在路由上，一条路由声明不出两个码。覆盖值（稀疏）随采集
  计划的 `params` 段下发并参与版本摘要；没覆盖的键由 collector 自己的环境变量
  兜底（`tuning.py`）。生效档位：即时档在下一个计划刷新周期内生效（默认 30s），
  重连档等该数据源下次重连（界面上「断开→连接」即可立刻换新值），重启档等
  采集进程下次启动。
- **`:write` 的结果未知时应先核对现场值。** 设备写入超时、应答缺失或无法确认投递
  状态时，首次回 503。平台在入队前已保留该幂等键 24 小时，期间同键重发回 409，
  包括请求取消和无法保存成功回执。仅在确知未执行时释放。无在线会话、驱动未连接、
  驱动尚未加载点位、不支持写入、缺点位编码、未知动作、设备明确拒绝值类型或点位写入
  都属于这一类。只有明确的错误回执才能按
  原因释放占位。老采集器的通用异常仍按结果未知处理。发布顺序为共享包、
  平台和采集运行时。

### 5.3 命令总线

Redis list RPC，与参考实现同形：请求 `collect:cmd:req`，应答 `collect:cmd:reply:{req_id}`，
请求体带**绝对墙钟 deadline**，超期的请求 leader 直接丢弃不应答。
platform 侧超时 10s（浏览）/ 5s（计划）。

---

## 6. 归档表

```sql
CREATE TABLE collect.point_history (
    source_id   uuid              NOT NULL,
    point_code  text              NOT NULL,
    ts          timestamptz       NOT NULL,
    value_num   double precision  NULL,
    value_text  text              NULL,
    quality     text              NOT NULL DEFAULT 'good',
    CONSTRAINT pk_point_history PRIMARY KEY (source_id, point_code, ts),
    CONSTRAINT ck_point_history_quality CHECK (quality IN ('good','uncertain','bad'))
);
SELECT create_hypertable('collect.point_history', 'ts',
    chunk_time_interval => interval '6 hours', create_default_indexes => FALSE);
ALTER TABLE collect.point_history SET (
    timescaledb.compress,
    timescaledb.compress_segmentby = 'source_id, point_code',
    timescaledb.compress_orderby   = 'ts DESC');
```

四条决策直接继承参考实现的实测结论，不重新推导：

| 决策 | 取值 | 理由（实测） |
|---|---|---|
| `chunk_time_interval` | **6 小时**，不是 1 天 | 1 天块 = 4109 MB 堆 + 索引约 9100 MB，超内存预算 4.59×；6 小时同时给出最好的压缩比（10.28×）。前提是宿主机 **≥16 GB 内存** |
| `compress_segmentby` | `source_id, point_code` | 21.56× 压缩；且按点位删除退化成丢弃整段、零解压（20.5ms）。**永远不要从 segmentby 里拿掉 `point_code`** |
| 主键 | 自然复合键，不是本仓默认的 `id UUID` | Timescale 要求分区列进每个唯一约束。这个 PK 一物三用：幂等去重 / 主查询索引 / 分区约束。没有它，"20 点位取最近 300 点"是 63042ms，有它 0.62ms |
| 无外键指向 `collect_sources` | — | 历史必须能在数据源删除后存活；且 hypertable 上的外键拖慢写入 |

**归档表里不加 `protocol` 列**——它会破坏 `compress_segmentby`，而协议是数据源的属性，
查得到，不必在每一行里重复。

聚合查询的 `time_bucket` **必须带 `timezone =>` 参数**。不带的话按 UNIX 纪元对齐，
东八区的日桶会从当地 08:00 开始，07:00 的数据落进前一天。这条要有测试锁死。

读侧的时刻与桶宽**必须绑 `datetime` / `timedelta`，不许绑它们的字符串形态**。
驱动按 `ts >= $n` 与 `CAST($n AS interval)` 的上下文把这两个占位符认成
timestamptz 与 interval，喂字符串是当场 `DataError`，对外表现为整条读侧恒 503。
这一条**假件测不出来**——只断言 SQL 文本的用例会全绿放行，故读侧必须有一条
对着真库跑的用例（`test_collect_history_archive.py`）。

[归档迁移](../server/services/collector-server/migrations/versions/2026_08_14_1500-9b7d4e2a61c8_add_point_history_hypertable.py)仅设置压缩策略，没有设置全局自动删除。`archive_retention_days` 约束[台账回填范围](DATASET_DESIGN.md#14-历史回填)，平台 worker 尚未按点位执行清理。若后续启用清理，应使用独立批处理，迁移中禁止回填和清理历史数据。
批删除有三条硬约束（实测）：谓词必须是字面量数组不能是子查询（否则触发解压元组上限），
必须带双向有界的 `ts` 范围，且删除后要周期性 `REINDEX`（压缩块上的 DML 会让索引膨胀 29×）。

---

## 7. 与实时通道的接线

collector **不直接推 WebSocket**。它只写 Redis 快照。
大屏的实时推送由 `platform-server` 的 `publisher` 角色读快照后推 `realtime-hub`
（[ADR-0005](adr/0005-实时通道与边缘网关的职责分界.md)），见 [`DASHBOARD_DESIGN.md`](DASHBOARD_DESIGN.md) §6。

配置页的实时读写走**同一个 publisher 角色的第二条链路**，主题
`collect:{source_id}`，见 §9。两条链路合用一个进程与一把租约，是因为它们的单活
理由完全相同；拆成两个角色只会多出一份部署单元与一把互不相干的租约。
⚠ 两条链路**各自兜错**：配置页那条读库失败，不许顺带让全厂大屏这一拍不更新。

---

## 9. 配置面（前端）与它的实时通道

配置页在 `web/app/src/pages/Collect/`，菜单「数据采集」下按协议分别提供
`Opcua/`、`ModbusTcp/`、`Http/` 三个页面；共用组件与脚本在分组目录的
`components/`、`scripts/` 下。
权限沿用 §5 的三个码：进页面 `collect:view`，增删改 `collect:manage`，
连通性测试 / 地址空间浏览 / 下发写值 `collect:operate`。

**一个协议一个主从单页**：`/collect/opcua`、`/collect/modbus-tcp`、`/collect/http`。
左栏的数据源查询、搜索、分页与运行态刷新始终带当前协议条件；右栏管理选中源的
点位。新建表单固定当前页面协议，OPC UA 支持地址浏览，Modbus TCP 使用只读轮询，
HTTP 支持 JSON 样例映射。选中源保存在 `?source=`，旧链接指向另一协议的源时，
跳转到对应协议页并保留查询参数。详情头上的「连接 / 断开」按钮改的是 `is_enabled`
（采集器按计划自动收敛，见 §4.4），状态徽标显示的是真实运行态——两件事在
按钮与徽标上各说各的（§9.2）。顶栏的「采集参数 / 归档参数」两个弹窗读写
`collect-runtime-params`（§5.2），字段清单、上下界与危险方向全部来自后端目录，
前端不手写一份。删除（数据源 / 点位）走「引用守卫」两级弹窗：普通删除 409 时
升级出「强制删除」，后果写在冲突文案里。

右栏的点位状态筛选查询所选源的全部点位，规则见 §5.2。切换状态回到第一页，
关键词与状态可组合查询；更换数据源清空这两项条件和选择项。页面直接展示后端
返回的分页结果，禁止再对当前页本地筛选。状态集合和匹配总数取查询时的结果，
点击“刷新列表”重新查询；当前值仍由 §9.1 的 WebSocket 实时推送，浏览器通道
断线或停止收到心跳时照常标陈旧，不把浏览器连接状态作为后端点位查询条件。

### 9.1 实时值：主题 `collect:{source_id}`

```
collector → Redis 快照 → publisher 的 collect 链路 → hub → 配置页
```

- **只推有人在看的数据源**，活跃集合由 hub 的订阅表推导（与大屏同源；hub 那边
  仍然不认识「数据源」这个词）。配置页绝大多数时间没人开着，没人看就零开销。
- **新观看者收一帧全量**，所以页面**不必**再发一次 HTTP 读初值；此后只推变化的。
- 两条发布链路共用点位状态口径。数据源未确认在线或快照属主不是当前租约持有者时，
  保留读数、采样时刻和质量，以 `stale` 推送。无快照以 `error` 推送。页面按接收状态
  和质量展示，详见大屏设计 §4.3。
- **点位清单按 TTL 重读**（`PLATFORM_COLLECT_LIVE_PLAN_TTL_S`，默认 10 秒）。
  采集点位表没有行版本可比，故靠周期重读 + 逐条比对收敛。⚠ 到期重读**不等于**
  清单变了：不比对就会每个 TTL 推一帧全量。这个周期同时是「新建的点位多久之后
  开始有实时值」的上界。
- **覆盖数据源全部点位**，按 `code` 升序通过数据库游标分批读取点位身份，
  Redis 快照也按批读取。`PLATFORM_COLLECT_LIVE_MAX_POINTS` 保留变量名以兼容
  已有部署，默认 1000，仅控制每批读取数量，不截断点位清单。推送仍受
  `PLATFORM_PUBLISH_MAX_ITEMS` 的单帧上限约束并分片发送，客户端按点位身份合并。
  值不变的点位也包含在每 15 秒的全量心跳中，避免页面误判末尾点位为陈旧。
- **推送方名字与大屏那条不同**（`platform-collect` vs `platform-publisher`）：
  主题对账靠「向 hub 要我名下的主题，多出来的注销掉」收敛，共用一个名字就会
  互相把对方的主题注销光。

### 9.2 界面上必须分得开的几件事

| 两件容易被合并的事 | 合并之后会怎样 |
|---|---|
| `is_enabled`（配置说它该采）／ `runtime.state`（此刻真在采） | 停用的源与连不上的源长得一样 |
| `unknown`（采集器没接手）／ `offline`（接手了连不上） | 前者该去查 collector，后者该去查现场 |
| 「没收到过」／「取不到」／有值 | 「取不到」被画成一个空值，是最难察觉的一类误判 |
| 值本身 ／ 它的采样时刻 | 只看值就分不出「现场稳着」与「早就不推了」 |
| 配置了多少个点位 ／ 采集侧真挂上多少个 | 差额（没订上的那些）永远不会有人发现 |
| 寻址串校验的 `passed` ／ `unverified` | 一条根本读不到的寻址串看起来完全正常 |

### 9.3 在线浏览导入：编码要人过一眼

浏览树勾中的节点在导入弹窗里**逐行确认点位编码**，因为编码是点位的身份，使用
§2 的可见 ASCII 规则（`PointCode` 约束），而现场用中文命名标记是常态。
弹窗每页只渲染 50 条草稿；校验和确认提交仍针对全部选中节点，跨页编辑保留，
隐藏页的编码错误也阻止提交并提供定位。切换数据源时关闭弹窗并清除旧草稿。

- **编码从寻址串的最后一段推**（`ns=2;s=A.B.OutletTemp` → `outlet_temp`），
  带中文的**整段转拼音**（`出口温度` → `chu_kou_wen_du`）。⚠ 不能只把中文当分隔符
  扔掉：`温度1` 那样只剩一个 `1`，而一张全是 `1`/`2`/`3` 的点表比留空还难查。
- **拼音字典按需动态加载**（一百多 KB）；加载不动就退回留空让人填，**不是**把节点
  丢掉。⚠ 「推不出编码就跳过、提示去点位表手工添加」是错的：它把整台中文命名的
  设备挡在门外，而点位表里的编码字段是同一套点位编码约束，一点没省事。
- **判重同时看本批与库里已有**，撞了自动挂序号；有一行不合法就不许提交——后端一批
  是原子的，一条编码不合规是整批被拒。
- **数据类型跟着现场读到的建**：浏览的引用描述里没有类型，采集侧因此仅为当前页读取
  `DataType` 属性（读不到就留空，不猜）。没读到的那些按弹窗里选的那一档建。

### 9.4 批量导入

CSV，浏览器内解析，**不引 xlsx 解析库**：现场的点表十有八九本来就是组态软件导出的
CSV，而带 BOM 的 UTF-8 CSV 在 Excel 里双击就能开、改完另存回 CSV，闭环是通的。
模板与导出走同一套列，导出的文件能原样导回来。

三件必须做对的：

1. **BOM 要剥**。Excel 存的 UTF-8 CSV 开头有一个 U+FEFF，不剥掉第一列表头就成了
   「U+FEFF + code」，整表被判成缺列，而肉眼看表头完全正常。
2. **不能 `split(',')`**。寻址串里带逗号是常事（`ns=2;s=A,B`），一刀切会把一列劈成
   两列，多出来的那列静默顶掉后面所有字段。
3. **三类问题分开讲**：这一行读不了（改文件）、文件内撞码（改文件，跳过开关救不了）、
   库里已存（默认更新，也可跳过）。混成一句「导入失败」，用户就只能一行行试。

导入以当前数据源和编码匹配，保留已有点位 id、node_key、历史与绑定。编码必填，
新编码还须填写名称、寻址串。空白字段不更新，明确的 0、false/“否”正常写入；
新增项的空白可选字段采用创建默认值。导入 API 的 null 同样表示保留，不改变
单点 PATCH 对可空字段的显式清空语义。界面分别报告新增、更新和未改动数量，
仅更新也刷新列表；仅填写寻址串时调用地址校验，提交成功后通知采集计划变化。
若并发请求抢先创建同一新编码，返回 409 并回滚本批全部修改，刷新后可重新导入。

提交按 `MAX_BATCH`（200）**切批，每批一个独立幂等键**——共用一个键会让第二批起被
后端当成同一次请求而静默丢失。后端一批是原子的，故失败要**按批**列出编码，只说
「失败」会让用户以为前面的批次也没有保存。文件内重复编码仍需先处理，不按行覆盖。

### 9.5 下发写值

真的往 PLC 写，因此：弹窗里同时摆出点位编码、寻址串与**当前值**（核对是下发前唯一
的人工防线）；幂等键在人点下「下发」的那一刻生成一次；**失败绝不自动重试**——写超时
不代表没写成功，重试可能向设备下发两次（runtime-resilience §2）。
解不出输入值时报错而不是猜一个：把 `abc` 当 0 写下去，PLC 会照单全收。

---

## 10. 一期不做

- Modbus TCP 之外的新 PLC 驱动。
- 归档的 continuous aggregate（先让原始表跑起来，聚合查询直接扫原始表）。
- 采集侧的 consumer group（单活租约已经保证单消费者）。
- 配置页上的历史趋势（点位历史接口已经有了，趋势页另算一件事）。
- xlsx 导入（CSV 已经闭环；真要 xlsx 时它是一次独立的依赖引入 + 锁文件 PR）。
