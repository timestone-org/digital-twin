# 空调开机数据与建模设计

从时序数据里抽出「每一次开机」，生成开机预测的训练数据，并处理同一房间多台
空调的开机组合。原始数据面的口径见 [`AC_DATA_DESIGN.md`](AC_DATA_DESIGN.md)。

本文负责事件判定、批次和人工排除。训练与推理见[房间预测工作流](AC_MODEL_DESIGN.md)，每日追加见[发布与每日增量](AC_PUBLISH_DESIGN.md)。

---

## 1. 通用语言

| 词 | 指什么 | 不叫什么 |
|---|---|---|
| **开机事件** `startup episode` | 一个房间从全停到达标的一次完整过程 | 不叫开机记录 / 启动 |
| **运行组合** `running set` | 这次开机里同时运行的那几台空调 | 不叫机组 / 分组 |
| **达标时长** `time to compliance` | 从起始时刻到房间达标的分钟数 | 不叫开机时长 |
| **抽取批次** `extraction batch` | 一次抽取跑出来的一整份事件数据 | 不叫任务 / 版本 |
| **人工排除** `manual exclusion` | 人工把某次开机标记为不可用于训练 | 不叫删除 |

**开机事件按房间记录。** 同一房间的机组共享热力空间，达标结果反映运行组合的共同作用。

---

## 2. 外部数据的核验结果

- 同一房间内的温湿度读数随时间共同变化，各机组探头仍可测到不同位置的温湿度梯度。
- 已观察到全房间同一分钟内同时上报 `fan_frequency = 0` 和 `workshop_temp_avg = 0`，
  下一分钟又恢复。抽取前须掩掉 `workshop_temp_avg = 0` 的行，避免误报停机与重启。
- 极端温度尖峰会把读数推出达标范围。训练前要过滤无效读数，并处理连续缺测。
- 运行组合随时间变化。历史样本最多的组合在近期可能很少运行，评估时应考虑时间分布。

---

## 3. 开机事件的判定规则

**这一节是本期的核心，每一条都直接决定标签的对错。**

一次开机事件的抽取，按顺序：

1. **冷启动前提**：房间内**全部**空调连续全停 **≥30 分钟**。
   默认要求冷启动。运行中再加开机组不会另起一次冷启动事件。
   该时间下限用于区分冷启动和短暂停机后恢复。
2. **起始时刻** = 第一台空调 `fan_frequency > 0` 的那一帧。
3. **组合窗口从第一台启动起算**。默认在起始时刻后 10 分钟以内加入的机组可并入组合。中途加开不会重置计时，未达标时已有机组退出记为组合变化。
4. **窗口关闭后，运行组合必须全程不变**，直到达标。任何一台启动或停止即
   **整条丢弃**（记录并标注原因，不参与训练）。
5. **达标判定**：房间内**每一台**空调各自的 `workshop_temp_avg` 与
   `workshop_humidity_avg` 均须同时落在各自配置的上下限内（闭区间）。
   只检查有效的上下限。整房没有有效条件时保留为 `unassessed`，达标时刻与时长为空。具备条件且首帧即达标才可以记为零分钟。
   ⚠ 达标窗口做成配置项，默认 **1 帧**；改成 N 帧要求连续 N 分钟满足。
   改这个值必须全量重算。
6. **上限**：100 分钟内未达标即丢弃并标注。
7. **数据质量**：窗口内出现连续 **>3 分钟**的缺失 / NULL / 清零，整条丢弃并标注。
   孤立单分钟缺口跳过、**不插值**——插出来的值会让「何时进入范围」变成我们
   自己编的答案。

判定顺序上的两处约定：

- 达标与运行集变更落在同一分钟时，**达标优先**（事件已经结束）。
- 无效分钟会打断「全停 ≥30 分钟」的连续计数。

---

## 4. 我们自己的数据（`platform` schema）

### 4.1 `hvac_ac_startup_batches` — 抽取批次

`id` · `room_id` FK · `params_fingerprint` text · `logic_version` int ·
`window_start` / `window_end` timestamptz · `status`（`running`/`ready`/`failed`）·
`is_current` bool · `shard_total` / `shard_done` int · `episode_count` int ·
`created_at` / `updated_at`

- 部分唯一索引：一个房间只能有一个 `is_current`。
- 两条 CHECK：`ready` 的批次必须 `shard_done = shard_total`，`is_current` 的批次
  必须是 `ready`（口径见 §5）。
- ⚠ **先算新批次、校验通过再原子切换**。绝不先删后算——中途失败会同时失去新旧两份。
- 每个房间保留最近 **3** 个批次，更老的清理。

分片行 `hvac_ac_startup_shards`：`(batch_id, month)` 唯一，
`status` 为 `pending`/`done`/`failed`/`skipped`，`error` 记住停在这个状态的原因。

### 4.2 `hvac_ac_startup_episodes` — 开机事件（事实，不含特征）

`id` · `batch_id` FK · `room_id` FK · `started_at` timestamptz ·
`running_set` text[]（空调 serial 升序）· `complied_at` timestamptz null ·
`duration_minutes` int null · `idle_minutes` int null · `outcome` text（`usable` / `set_changed` /
`timeout` / `data_gap` / `unassessed`）· `readings` jsonb（起始帧上每台的原始读数）·
`created_at` / `updated_at`

- 唯一约束 `(batch_id, started_at)`。
- ⚠ **只存事实，不存特征**（§6）：特征工程的迭代频率远高于事件定义，混在一张表
  里会让快的那个拖着慢的那个全量重算。

### 4.3 `hvac_ac_startup_exclusions` — 人工排除

`id` · `room_id` FK · `started_at` timestamptz · `reason` text ·
`excluded_by` text · `created_at`

- 唯一约束 `(room_id, started_at)`。
- ⚠ **按自然键挂，不挂事件行**：重算会换掉整批事件行，挂在行上的人工判断会被
  静默清空。重算后按键重新套用，并在批次摘要里报告**有多少条没能对上**——参数
  一变，某些事件的起始时刻会平移，旧键就落空了，这必须说出来。

---

## 5. 抽取的运行时

- **`worker` 角色 + Redis Stream**（ADR-0002）。⚠ **API 角色永不跑重任务**：
  HTTP 只负责入队与查进度。
- **分片按「房间 + 月」**，每片独立幂等，失败可单独重试。
  ⚠ **写入按起始时刻归属分片，读取必须向两侧越界**：向前取冷启动和全停回看窗的较大值（默认 720 分钟）、
  向后 100 分钟（判达标上限）。读取也卡死在月界内的话，跨月的那次开机会在
  1 月分片里被判成「没达标」、在 2 月分片里根本看不到起始——**一次开机凭空消失，
  而两个分片都报成功**。
- 分片状态、批次快照和带 `traceparent` 的分片信封在同一事务落库。提交后 API
  后台和 worker 定期补投共用短租约，Redis 调用在事务外。请求进程退出后可从库中补齐投递。
- 消费者按 `dispatch_id` 认领当前分片，已有终态的分片不重读外库。事件仍按自然键 upsert
  防止重复落库。分片投递与补投见[调度实现](../server/services/platform-server/src/platform_server/apps/hvac/services/ac_dispatch.py)。
- ⚠ **每一片都必须停在终态**：`done` / `failed` / `skipped`（批次已不在跑）。
  消息一旦被确认就不会再来第二遍，分片行还停在 `pending` 就是永远停在那里：
  批次卡在 43/45，而队列里一条消息都没有。日志同理——跳过与跑完必须是两个
  event，混成一条的话卡住的批次在日志里与跑通的一模一样。
- ⚠ **不完整的批次绝不许成为当前批次**，这条由**两道**闸守：收尾时比的是「每
  一片都跑完了」（`done` 数与分片行总数都要对上 `shard_total`，只比「done 够
  不够多」的话多出来的一行就能替一片没跑的顶上），以及批次表上的两条 CHECK
  （`ready` 必须完整、`is_current` 必须 `ready`）。第二道不是冗余：绕开应用直接
  改库同样能把一份缺片的数据摆上页面，而它看起来与正常切换毫无区别。
- `episode_count` 随分片跑完一路更新，不等到切换那一刻才算——否则卡住的批次
  会一直报 0 条，而库里躺着几百条。
- **重算期间页面显示上一批次的完整数据** + 一条进度提示。⚠ 让人看到半份数据比
  看到旧数据危险：半份数据看起来是完整的，没有任何迹象说明它只抽到 6 月。
- **每日增量**在这之上：每天 00:00 把刚过去那一天的事件**追进当前批次**，
  批次因此不再是「一次跑出来的不可变快照」。口径与那个取舍的代价见
  [`AC_PUBLISH_DESIGN.md`](AC_PUBLISH_DESIGN.md) §6。
- **参数指纹** = 抽取规则版本、参数、业务时区、房间成员、绑定及逐台两季达标配置的规范化摘要。指纹与当前数据不符即在
  页面上提醒重算。⚠ `logic_version` 由改抽取逻辑的人手动 +1；不对代码求哈希，
  否则一次格式化就触发全量重算提醒，很快没人理它。
  ⚠ 「手动」不等于「靠记」：改了 `ac_startup_rules.py`、`ac_startup_frames.py`、`rooms.py` 或 `seasons.py`
  的**代码**却没改 `LOGIC_VERSION` 的 PR，会被 `scripts/gates/check_logic_version.py`
  报红。否则一次没改参数的纯行为改动指纹分毫不变，页面会把旧规则算出的数据
  当成当前的。只改这些文件里的 `#` 注释不算。v4 只区分无条件冷启动的结局，明确沿用
  v3 指纹与预测工件；其他版本默认使用自身版本。v3 的原始事件原样保留，只有可信冻结快照
  能证明当时无条件才在读侧投影为未评估。拿不到可信快照时仍显示原记录，可以显式重算。

---

## 6. 抽取结果如何进入工作流

开机事件源按房间与批次读取全量事件。训练标签为达标分钟数。没有标签的行保留空值，人工排除、事件结果和起始帧读数可用于核对样本。默认工作流显式筛选训练样本，再选择特征、填充缺失值、按时间切分、训练和评估。

预测特征使用开机前的可用观测。运行组合是待预测的方案，不能用开机后才知道的结果充当输入。训练参数、采用版本和适用范围以冻结工作流与房间绑定为准，支持房间、单机和精确组合。详见[建模流程](AC_MODEL_DESIGN.md)和[预测下发](AC_PUBLISH_DESIGN.md)。

## 7. 对外接口

批次摘要返回房间数据源的可用历史并集（`source_range`）及逐台诊断（`source_checks`）。
诊断包含空调 ID、序号、读取状态和该台可用的起止时刻。缺少分钟数据绑定、已绑定但历史为空、
EMS 暂不可用分别提示；读 EMS 超时的总预算和故障隔离适用于整个请求。
外库读取未完成时保留平台已有批次与事件，整房范围留空。省略外库读取
（`include_source_range=false`）时两个字段均为空，旧客户端可继续只读 `source_range`。


沿用 `ac:view` / `ac:manage`，不新开权限码。

```
GET  /api/v1/platform/rooms/{room_id}/startup-episodes             （游标分页，可按组合/结果/预测来源/模型版本/时间范围过滤）
GET  /api/v1/platform/rooms/{room_id}/startup-batches              （批次列表与当前批次）
POST /api/v1/platform/rooms/{room_id}/startup-batches:rebuild      （入队重算）
PUT  /api/v1/platform/rooms/{room_id}/startup-exclusions/{started_at}
DELETE /api/v1/platform/rooms/{room_id}/startup-exclusions/{started_at}
GET  /api/v1/platform/rooms/{room_id}/startup-prediction-summary   （历史/线上预测对比摘要与图表点位）
GET  /api/v1/platform/rooms/{room_id}/startup-prediction-backfills （最近历史预测补全任务列表）
POST /api/v1/platform/rooms/{room_id}/startup-predictions:backfill （202 异步补全历史预测，支持 Idempotency-Key）
```

⚠ `:rebuild` 是动作端点，POST；它**只入队**，不在请求里干活。

## 8. 页面

`/hvac/startups`（「开关机事件」），进主导航（可在全部车间或单一车间中选择房间，支持通过顶部切换器或 `?tab=shutdown` 在「开机事件 / 关机事件」间切换），沿用 `ac:view`。

- 事件列表：开机视图展示起始时刻、运行组合、达标时长、预测时长（悬停展示来源与偏差）、结果；关机视图展示关机时刻、停前运行组合、首次失标时长、达标维持时长、预测失标时长、结果。
- 组合覆盖度：每个组合各有多少可用事件（随当前开关机视图切换）。
- 单条下钻：复用原始数据页的折线，画出开机到达标或全停至失标的温湿度曲线。
- 人工排除：带原因，**被排除的事件置灰保留、不消失**（开关机各自按自然键独立存储）。
- 参数指纹不符时给出重算提醒；重算中显示进度且仍展示上一批次；支持一键触发「补全历史预测」（`ac:manage`）。

## 9. 开机预测记录与历史补全

- **记录与留存**：`hvac_ac_startup_episodes` 扩展保存 `predicted_duration_minutes`、`predicted_model_id`、`predicted_model_version_id` 与 `prediction_source`（`recorded` / `backfilled`）。同口径另设自然键留存表 `hvac_ac_startup_predictions`（按 `room_id, started_at, running_set` 唯一）与房间生效开机模型时间线 `hvac_room_model_history`，确保日增量整窗替换与全量批次重算时不会丢失已记录的历史预测。
- **生效模型选定**：同一房间优先取启用自动发布（`is_enabled=true`）且具备可用开机工作流绑定的预测配置，其次按 `updated_at DESC, trained_at DESC, id DESC` 选定；配置内按精确组合 / 单机优先于房间级绑定。
- **采集节奏与降级**：沿用每日增量与全量分片抽取节奏，推理仅使用开机前 `[T-1min, T)` 实测与全停时长；缺测时保持空值绝不置零，已达标场景保留 `0.0` 分钟；EMS 或推理失败仅降级留空并记日志，不阻塞开机事件落库。
- **历史补全**：通过 `:backfill` 异步接口 + worker 消费者或一次性脚本 `scripts/backfill_startup_predictions.py` 使用房间当前生效开机模型回填。默认仅补全空值，可选 `should_recompute_backfilled=true` 重算历史补全记录；**`recorded` 真实记录在服务层与 SQL `WHERE` 双重保护下绝不被覆盖**。
- **对比评估与防泄漏**：共享组件「历史 / 线上预测对比」挂载在预测工作台「模型评估」与模型详情「评估」下方，分别统计全部、`recorded` 与 `backfilled` 样本的 MAE / RMSE / 偏差以及 0 分钟与等待事件子指标。工作流事件源将预测字段作为只读审计列（`ROLE_IGNORED`）透出，由 `hvac_startup_filter` 自动剔除，防止训练泄漏。

## 10. 抽取与训练的边界

重算生成新批次，人工排除保留原始事件。日增量更新当前批次，两者均不直接替换线上模型。训练、评估、采用与点位发布分别操作。

## 季节范围与批次快照

每条开机事件按自己的开机时刻、业务时区，为房间每台已绑定机组分别选择冬季或非冬季范围，并固定到本事件结束。全部机组同时满足各自范围才达标；跨季节午夜不会中途换目标。全量与日增量共用同一判定。事件读面回显逐台采用的范围。

批次保存完整机组、成员、绑定、两季范围、时区和抽取规则快照，其规范化指纹决定是否过期。月分片使用快照，完成时复查；日增量在取数前后复查，配置变化即不追加。没有快照的历史批次要求全量重抽。日期自然进入另一季不会改变指纹。[抽取规则](../server/services/platform-server/src/platform_server/apps/hvac/services/ac_startup_rules.py)使用逻辑版本 4，配置指纹兼容版本 3。

批次晋升与日增量的终态复查持有房间共享行锁直到事务提交，配置写入口共用房间排他行锁边界；空房间新增成员与向房间迁入机组也参与同一互斥。

## 11. 关机事件记录、批次与历史预测补全

平台按与开机事件对称的结构持久化记录**全房关机事件**，供人工核对、关机建模直读及历史/线上关机预测对比。

- **判定规则**（[关机抽取规则](../server/services/platform-server/src/platform_server/apps/hvac/services/ac_shutdown_rules.py)，`SHUTDOWN_LOGIC_VERSION = 1`）：
  - 要求房间内**全部空调均已绑定**分钟数据源，才能确认全房已完全停机。
  - 从「上一分钟至少一台运行」切换至「当前分钟全房停机」时开启一次关机事件；以停机时刻业务时区选定逐台当季达标范围并固定到本次事件结束。
  - 若停前帧已不达标记 `pre_noncompliant`；若整房无有效限值或中途跨季节边界记 `unassessed`；若停机首帧即失标记 `usable` 且 `loss_minutes = 0`；持续追踪直至首次越界（`usable`）、复开（`restarted`）、数据缺口或无效读数（`data_gap`）或超过失标追踪上限（默认 **720 分钟 / 12 小时**，`timeout`）。
  - 同时记录停机前最后一帧读数（`readings`）、已确认达标维持时长（`hold_minutes`）及停机前 5 分钟温湿度线性斜率（`temp_slope_5m` / `humidity_slope_5m`，要求连续 6 帧且运行组合稳定，缺失保留空值）。
- **平台存储表（`platform` schema）**：
  - `hvac_ac_shutdown_batches` / `hvac_ac_shutdown_shards` / `hvac_ac_shutdown_episodes` / `hvac_ac_shutdown_exclusions`：批次晋升、月度分片、事件事实与自然键人工排除语义与开机事件一致；`hvac_dispatches.kind` 扩展支持 `shutdown_shard`，分片流配置为 `PLATFORM_ACSHUTDOWN_STREAM` / `PLATFORM_ACSHUTDOWN_GROUP`。
  - `hvac_ac_shutdown_predictions` / `hvac_room_shutdown_model_history` / `hvac_shutdown_pred_backfills`：按自然键 `(room_id, started_at, running_set)` 持久留存关机失标预测，记录房间生效关机模型时间线并支持异步历史补全；推理直接复用已记录的停前读数与 5 分钟斜率（零额外外库查询），停前已失标返回 `0.0`，缺测或缺少必需趋势绝不置零，且 `recorded` 记录受服务层与 SQL `WHERE` 双重保护不被补全覆盖。
- **每日增量**：复用 `ac_daily_worker`，调度取拥有开机或关机当前批次的房间并集；消费者分别执行开机与关机日增量且相互故障隔离；关机日增量向左回退 `loss_cap_minutes`（默认 720 分钟）重判跨午夜事件。
- **对外接口**（沿用 `ac:view` / `ac:manage`）：

```
GET    /api/v1/platform/rooms/{room_id}/shutdown-episodes             （游标分页，支持 outcome/running_set/prediction_source/model_version_id/时间窗/排除/预测过滤）
GET    /api/v1/platform/rooms/{room_id}/shutdown-batches              （关机批次列表、当前批次、组合覆盖与数据源诊断）
POST   /api/v1/platform/rooms/{room_id}/shutdown-batches:rebuild      （202 入队重算，支持 Idempotency-Key）
PUT    /api/v1/platform/rooms/{room_id}/shutdown-exclusions/{started_at}
DELETE /api/v1/platform/rooms/{room_id}/shutdown-exclusions/{started_at}
GET    /api/v1/platform/rooms/{room_id}/shutdown-prediction-summary   （历史/线上关机预测对比摘要与图表点位）
GET    /api/v1/platform/rooms/{room_id}/shutdown-prediction-backfills （最近历史关机预测补全任务列表）
POST   /api/v1/platform/rooms/{room_id}/shutdown-predictions:backfill （202 异步补全历史关机预测，支持 Idempotency-Key）
```
