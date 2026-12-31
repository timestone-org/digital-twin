# collector-server 上下文

采集运行时：唯一持有现场连接的进程。按采集计划建会话、订阅采样、写实时快照与历史归档，并执行来自 platform 的浏览与读写命令。数据在 `collect` schema，写独占（[ADR-0003](../../../docs/adr/0003-一库多schema且写独占读放行.md)）。切线与驱动分层见 [ADR-0001](../../../docs/adr/0001-采集运行时独立成服务而配置面留在平台.md)。

采集计划、命令信封、快照键与运行态列名共用 [`domain/collectwire`](../../domain/collectwire/README.md#内容)。采集器负责传输实现与驱动适配，配置面的校验规则见[平台上下文](../platform-server/CONTEXT.md)。

---

## 1. 通用语言

| 词 | 指什么 | 不要叫成 |
|---|---|---|
| **数据源**（source） | 一个可连接的现场端点：协议 + 地址 + 凭据 | ~~服务器~~（`opcua-server` 占了「服务端」，方向相反） |
| **点位**（point） | 数据源下的一个测点，身份是 `point_code` | ~~节点~~（大屏那边的 node 是画布节点） |
| **采集计划**（plan） | platform 下发的全量配置，collector 的唯一输入 | |
| **驱动**（driver） | 一种协议的实现 | ~~适配器~~（前端取数那侧才叫 provider） |
| **会话**（session） | 一个数据源的一生：连 → 订阅/轮询 → 心跳 → 退避 → 拆 | |
| **快照**（snapshot） | 点位的当前值，在 Redis 哈希里 | |
| **归档**（archive） | 点位的历史值，在时序库里（TimescaleDB 超表或 TDengine 超级表） | |
| **准入**（admission） | 一条读数够不够格进历史：首值 / 心跳 / 超死区 / 质量翻转 | |
| **心跳补发**（heartbeat） | 在线订阅着却很久没变的点位，由归档缓冲每秒扫一遍主动补一行；时间戳落在「锚 + 整数个心跳」的网格上 | ~~结转~~（那是台账层被否掉的 LOCF，DATASET_DESIGN D3） |

⚠ `opcua-server` 与本服务方向相反：那边本平台是**服务端**，被上位机连；这边本平台是**客户端**，去连 PLC。两者共用协议名，不共用任何代码、表或运行时。

## 2. 不变式

1. **协议知识只在 `apps/collect/drivers/<协议>/` 里。** 缝在 `ValueSink` 上：值一旦离开驱动就是协议无关的四元组 `(point_code, value, ts_ms, quality)`。
2. **`asyncua` / `pymodbus` / `snap7` 只允许出现在各自的 `drivers/opcua/` / `drivers/modbus_tcp/` / `drivers/s7/` 下。** 这是「协议知识不外泄」唯一可机器执行的表述，由 `tests/contract/test_driver_isolation.py` 守住。
   HTTP 认证、受限请求与响应解析只在 `drivers/http/`；共享静态配置形状在 `collectwire.http`，见 ADR-0057。
3. **`ValueSink` 是纯同步、零 `await` 的回调。** 它跑在协议库的回调里，两万个点位的回调里有一个 `await` 就会压垮事件循环。也正因为零 await，缓冲的原子交换不需要锁。
4. **`browse` 不支持时抛 `BrowseNotSupported`，绝不返回空列表**——空列表与「这台设备确实没有点位」分不开。
5. **拿不到计划就空转并响亮告警，不许用过期缓存猜。** 计划只在进程内存里，不落盘。
6. **Redis 不可达一律判非 leader。** 宁可没人干活，也不要两个进程对同一台设备建会话。
7. **就绪与是不是 leader 无关。** 热备副本没有任何会话，但它随时准备接管。
8. **归档只认四元组。** `apps/collect/archive/` 不认识任何驱动类型，值的两列编解码只用 `timeseries.split_value` / `read_value` 这一份。
9. **先写库成功再 `XDEL`，顺序不可交换。** 反过来会在库写失败时丢数据；正过来最坏是重投，而重投由归档表的自然主键去重挡掉。
10. **归档失败绝不阻塞采集。** 每一处 Redis/DB 调用都是 `try/except → 记日志 → 返回`：采集断了是事故，归档断了是降级。
11. **两个缓冲都有显式上限。** 归档缓冲满了丢最旧并计数（`COLLECT_ARCHIVE_BUFFER_MAX`），Stream 顶到 `MAXLEN` 会响亮告警——静默丢弃是参考实现里最难查的那类问题。
12. **心跳是主动补的，不是等出来的。** 订阅只在值变了才回调，准入里「心跳到期」那条对稳定的点位永远等不到；归档缓冲每秒扫一遍在线订阅着的数据源主动补行（COLLECT_DESIGN §4.3 ③'）。掉线与丢主之后不补——补出来的行与实测的分不开。

## 3. 驱动接口

[驱动协议](src/collector_server/apps/collect/drivers/base.py)定义能力、连接、点位登记、订阅、轮询、写入和分页浏览。[注册表](src/collector_server/apps/collect/drivers/registry.py)装配 OPC UA、只读 Modbus TCP、只读西门子 S7 和只读 HTTP JSON 驱动。

运行时按能力选择订阅或轮询。轮询前用 `load_points` 登记点位，`read_many` 和 `write` 按编码寻址。浏览分页与游标释放见[采集设计](../../../docs/COLLECT_DESIGN.md#52-接口)。

计划通过 [adapt.py](src/collector_server/apps/collect/plan/adapt.py) 转换成连接与点位定义。共享计划只携带跨进程配置，协议操作保留在驱动内部。

## 4. 关停顺序

**不是启动的逆序**（[runtime-resilience §8](../../../docs/agents/runtime-resilience.md)），顺序由 `app.py` 的常量显式声明、`tests/contract/test_shutdown_order.py` 锁死：

```
命令总线（停收新活） → 计划通知 → supervisor（拆会话 → 快照冲尾窗 → 让租约） → sink（停循环）
  → 归档缓冲（冲尾帧进 Stream） → 归档 writer（把 Stream 排干进库） → 数据库（及独立时序存储） → Redis
```

⚠ **让租约排在拆会话之后**，与通例的「先让位」相反：先让位会让热备在我们还握着现场会话时连上去，而**重复会话击穿设备的会话上限**正是本服务的头号故障（ARCHITECTURE §1）。多等的那一小会儿远比双份会话便宜。

⚠ 两个缓冲必须比会话晚停——它们要接住拆会话时补交的尾帧；归档 writer 又比缓冲晚停，它要把那一帧排进库。

## 5. Redis 上的接口

| 面 | 键 | 谁读 |
|---|---|---|
| 选主租约 | `collect:leader`（TTL 15s，CAS 续/让） | 本服务与 `platform-publisher` |
| 快照 | `collect:snapshot:{source_id}` 哈希，字段 = `point_code` | `platform-publisher` 读，见 DASHBOARD_DESIGN §6 |
| 快照属主 | `collect:snapshot-owners:{source_id}` 哈希，字段 = `point_code` | `platform-publisher` 核对当前租约及原始读数的 SHA-256 |
| 归档流 | `collect:archive:{source_id}` Stream，一条条目 = 一批行 | 只有本服务（writer 读完即 `XDEL`） |
| 命令总线 | 请求 `collect:cmd:req`，应答 `collect:cmd:reply:{request_id}` | platform 发、本服务应 |
| 计划变更通知 | `COLLECT_PLAN_CHANNEL`（与 platform 同值） | platform 发、本服务订阅 |

快照字段的载荷是 `{"value":…, "ts_ms":…, "quality":…}`。**键名与字段名取自 `collectwire`，读侧用的是同一份**，故不再有两侧比对的用例，编码这一步由 `tests/contract/test_snapshot_payload.py` 守；归档条目的信封（`rows` + `traceparent`）与流键只有本服务读写，由 `tests/contract/test_archive_envelope.py` 锁死。

⚠ 运行态表是唯一还需要比对的一条：ORM 的列名从**属性名**推出来，两侧 import 同一份常量**拦不住属性改名**。`tests/contract/test_source_state_columns.py` 靠 `__table__` 反射守住这个缺口。

⚠ 归档条目**必须带 `traceparent`**：落库发生在另一拍、可能在另一个副本上，漏了它链路就在异步处齐断。
⚠ writer 靠 `SCAN collect:archive:*` 找流，不按计划列举：数据源从计划里删掉之后，它留在流里的行仍然必须落库。
⚠ 快照只为持有租约、计划有效且在线的数据源续期。接管和点位清单变更时清掉停采字段，保留仍在采的点位值。

每次取得租约都换令牌。快照的写入、续期和清理在 Redis 核对当前令牌后原子执行，
失去租约后丢弃快照窗口。正常关停持租约冲完尾窗，再主动让位。设备侧仍靠
renew-or-die 停止继续请求；归档依靠主键去重。

## 6. 命令总线的不变量

- **只有当前租约持有者能取出请求。** Redis 在同一操作内核对租约令牌并按入队顺序取出请求。
- **现场会话命令只对计划里的数据源执行。** 保存前的 OPC UA 证书发现仅查询公开端点元数据，无会话、无凭据。浏览一台还没保存的数据源会被拒（`source_offline`）：凭据因此永远不必经过 Redis，配置面必须先保存再浏览。
- **超期请求直接丢弃、不应答。** 请求体里带的是**绝对墙钟** `deadline_ms`；发起方早已超时走人，这时再问现场只是白白占一次设备往返。

## 7. 非目标

HTTP 为只读 JSON 采集，支持常用认证与同响应多个 JSON Pointer 点位；沿用快照与归档四元组。
网络默认关闭，由精确 origin 清单授权，规则见 [HTTP 采集指南](../../../docs/HTTP_COLLECT_GUIDE.md)。

| 不做 | 原因 |
|---|---|
| Modbus TCP / 西门子 S7 之外的新 PLC 驱动 | 已支持只读 Modbus TCP（ADR-0056）与只读西门子 S7（ADR-0071），其余品牌协议按阶段扩展 |
| 业务 HTTP 面 | 配置面留在 platform，这里只有探针 |
| 归档的 continuous aggregate | 先让原始表跑起来，聚合查询直接扫原始表（COLLECT_DESIGN §6） |
| 按点位的保留期执行 | 压缩与保留期分开。点位配置影响台账回填下界，`platform-worker` 尚未按点位自动删除历史，详见[归档表](../../../docs/COLLECT_DESIGN.md#6-归档表) |
| 采集侧的 consumer group | 单活租约已经保证单消费者 |
| 命令总线的 `validate` 动作 | 线上已有这个动作（platform 会发），本服务一期不实现，回 `unknown_action`；发起方据此记「未校验」而不是「通过」（ADR-0001）。实现集是 `SUPPORTED_ACTIONS`，它是 `collectwire.ACTIONS` 的真子集 |
| 直接推 WebSocket | 只写 Redis 快照，推送归 `platform-publisher`（ADR-0005） |

## 8. 数据

`collect` schema 两张表，platform 都只读。**无外键指向 `platform.collect_sources`**——禁跨 schema 外键、JOIN 与事务（ADR-0003）。

- `collect_source_states`：一个数据源一行运行态，主键就是 platform 那边的数据源 id。
  上报先在短事务领 PostgreSQL 完整事务号，再到 Redis 核对会话绑定的租约，最后按
  `report_order` 原子比较写入。这样丢主前已经开始的数据库写入也不能覆盖新主运行态。
  展示更新时间仍读 `updated_at`，存量行在第一次有效上报时自然补齐顺序。
- `point_history`：点位历史宽表，超表。列契约在 `domain/timeseries`，DDL 的实测理由见 [COLLECT_DESIGN §6](../../../docs/COLLECT_DESIGN.md)。三条不许动的取值：

| 取值 | 为什么 |
|---|---|
| `chunk_time_interval = 6 hours` | 1 天的块实测 4109 MB 堆 + 约 9100 MB 索引，超内存预算 4.59×；6 小时同时给出最好的压缩比（10.28×） |
| `compress_segmentby = 'source_id, point_code'` | 21.56× 压缩，且按点位删除退化成丢弃整段、零解压。**永远不要从段键里拿掉 `point_code`** |
| 主键 `(source_id, point_code, ts)` | Timescale 要求分区列进每个唯一约束；这个键一物三用——幂等去重 / 主查询索引 / 分区约束 |

压缩策略是 `add_compression_policy(…, INTERVAL '7 days')`：热区盖住迟到数据，比它更老的块自动压缩。**迁移不设全局保留期**。按点位的处理边界见 §7。

⚠ 归档表里**不加 `protocol` 列**：它会破坏段键，而协议是数据源的属性，查得到，不必在每一行里重复。
⚠ 建表要求库里能装 `timescaledb` 扩展（迁移里 `CREATE EXTENSION IF NOT EXISTS`）。装不上就该响亮失败——退化成一张普通大表要等到几亿行才会被发现。

### TDengine 归档引擎（`TIMESERIES_ENGINE=tdengine`）

按 [ADR-0072](../../../docs/adr/0072-时序数据库扩展支持TDengine.md)，采集归档支持独立 TDengine 3.3 引擎，既可与 MySQL 组合部署，也可与 PostgreSQL 独立分库部署：

- **超级表与确定性子表**：数据写入超级表 `collect_point_history`（列 `ts TIMESTAMP, value_num DOUBLE, value_text VARCHAR(65000), quality VARCHAR(16)`；标签 `source_id VARCHAR(36), point_code NCHAR(512)`）。子表名由 `timeseries.point_subtable_name(source_id, point_code)` 生成确定性、大小写敏感的 `cph_<sha256[:32]>`，安全兼容特殊符号与大小写区分。
- **Keep-First 幂等与 STMT2 批写**：`TdenginePointHistoryStore` 实现 `HistoryStore` 协议。每批先严格校验 `source_id`/`point_code`/`ts`/`quality`/`value_text`（UTF-8 ≤ 65000 字节），批内按到达顺序 Keep-First 去重；随后通过 L1 超级表 `LAST(ts)` 缓存分片并发查询跳过单调新写子表，仅对 `min(batch_ts) <= last_ts` 的碰撞子表执行 L2 精确判重（窄窗按超级表区间分片查询，宽跨度回退单子表 `WHERE ts IN (...)`），过滤后按 `ts ASC` 排序经 STMT2 多子表批量落库并返回真实新增行数。
- **毒行隔离与连接生命周期**：数据类异常（`ValueError` 及 `TdengineError.is_data_error`）触发 `ArchiveWriter` 逐行隔离丢弃；连接/超时异常保留条目在 Redis Stream 下拍重试。`container.py` 在 TDengine 模式下装配 `AsyncTdengineClient`（不建 SQLAlchemy `timeseries_database`），`app.py` 挂接 `timeseries` 就绪探针、启动自检与 `timeseries_client` 关停钩子（排在 `archive_writer` 之后、`redis` 之前）。建库与超级表 DDL 由 `server/deploy/tier_bootstrap.py` 幂等自举（[ADR-0058](../../../docs/adr/0058-数据库迁移由单一部署作业调度.md)）。
