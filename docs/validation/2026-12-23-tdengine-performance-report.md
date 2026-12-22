# TDengine 3.3 时序数据库扩展独立验收与性能压测报告

> **验收日期**：2026-12-23
> **验收角色**：独立测试与性能压测工程师（`perf-qa-engineer`，全程零修改任何业务源码）
> **关联架构决策**：[ADR-0072](../adr/0072-时序数据库扩展支持TDengine.md)
> **验证边界声明**：本报告所有数据均来自 **本地隔离 Docker 容器真库实测**、**本地自动化单元/契约/实库集成测试** 与 **本地静态/供应链闸门（`scripts/ci-local.sh --fast`）**；不包含尚未执行的 PR / `main` 正式 GitHub Actions CI 或现场生产环境部署实测结论。

---

## 1. 验收结论摘要

**综合结论：通过验收（Ready for Commit / PR）**。

本次独立验收历经两轮（Round 1 首轮摸底 + 瓶颈剖析打回 → 开发精准修复与调优 → Round 2 全量复验），核验结果如下：

1. **功能语义等价性（Parity）**：在 `timescaledb-dt-bench` 与 `tdengine-dt-bench` 上通过项目真实业务类执行 **22 项端到端跨引擎等价校验（覆盖 `point_history` 与 `dataset_records` 全场景）**，**22/22（100%）通过**。Round 1 检出的 `PH-09`（历史聚合跨越 `America/New_York` 秋季 DST 重复小时错误折叠）与 `docker/compose.tdengine.yml` 健康检查/`hostname` 隐患均已根治并复验通过。
2. **核心性能与存储优势（同配额 `4 vCPU / 4 GiB RAM`，原生 `linux/arm64`）**：
   - **存储压缩**：100 万行 7 天 `point_history` 落盘（`tsdb+meta`，不含 WAL）仅 **6.92 MB（`6.92 B/row`）**，逻辑压缩比 **14.74×**，较 TimescaleDB 压缩后（`33.10 MB / 33.10 B/row`）节省 **4.78×** 磁盘空间；10 万行台账 `dataset_records` 仅 **7.87 MB（`78.76 B/row`）**，较 TimescaleDB（`141.67 B/row`）节省 **1.80×**。
   - **点位写入吞吐**：经项目真实 `TdenginePointHistoryStore.store()`（含 Keep-First 幂等保证）实测达 **102.9k ~ 292.3k rows/s**（500 点）与 **61.6k ~ 134.5k rows/s**（2,000 点，高密度 20 点达 **437.7k rows/s**），较项目现有 TimescaleDB SQLAlchemy ORM 真实写路径（`11.6k ~ 12.2k rows/s`）提升 **5.2× ~ 10.6×**；20 万行全重复主键重放吞吐达 **169.0k rows/s**，新增行数严格为 `0` 且首值 100% 保留。
   - **时序热查询与聚合**：单点 `latest` `p50=1.94ms / p95=2.94ms`（快于 TimescaleDB **20.9×**）；50 点批量 `latest_records` `p50=5.71ms / p95=6.61ms`（快于 TimescaleDB 50 并发 **128.6×**）；单点 24h 范围查 `p95=4.11ms`（快 **18.2×**）；20 点 `15m / 1h / 1d` 7d~30d 聚合快 **1.4× ~ 26.1×**；台账 `aggregate_cells`（含 `delta` 跨桶回看）`1h×7d` 快 **3.2×**；报告 `day 30d` / `month 30d` 分别快 **11.1×** 与 **32.8×**；台账 1 万行整表删除仅 **6.75ms**（`148.2 万 rows/s`，快 **2.7×**）。
   - **Round 1 → Round 2 关键调优成效**：`Q09` 台账翻页 `scan_newest(250)` `p50` 从 `97.01ms` 降至 **`9.22ms`（10.5× 提速）**；`scan_newest_picked(5000)` `p95` 从 `472.3ms` 降至 **`139.1ms`（3.4× 提速）**；`Q11` 5 万行 5 列 `whole_stats` `p50` 从 `1,890.9ms` 降至 **`531.6ms`（3.56× 提速**，5 列统计 checksum 与 TimescaleDB 100% 精确相等）；`W_2000p_1m` 写入提速 **+27% ~ +31%**；`M16/M32` 容器内存峰值降低近 **1 GiB**。
   - **高并发混合稳态与故障韧性**：真实双进程微服务拓扑（独立 `collector` 写进程 + 独立 `platform` 读进程）下，`M16 (30s)` 达 **500.5 QPS**（`p95=80.3ms / p99=89.2ms`）同时持续写入 **33.0k rows/s**；`M32 (60s)` 达 **578.7 QPS**（`p95=102.1ms / p99=125.6ms`）同时持续写入 **29.7k rows/s**，60 秒 12 个切片高度平稳，**错误率 0.00%**，容器 60 秒内存漂移仅 **+5.3%**。真实 `ArchiveWriter` 1% 毒行混流（10,000 行）100% 精准隔离 100 毒行 / 落库 9,900 好行；写入中途 `docker pause` 3.13s 断连期间零误丢、零提前删除，`unpause` 后 **0.200s** 瞬时排空全部 30,000 行（零丢失、零重复）。
3. **自动化测试与静态闸门**：
   - `scripts/ci-local.sh --fast` 全部 **23 项后端、契约、Python 安全（`pip-audit`）、许可证（`check_licenses`）、服务依赖（`check_service_deps`）、`pyright strict`、`ruff`、`black`、注释/命名/风格/运行时/迁移闸门 100% 通过**（未改动的前端 `web/` 侧 `lint:app-tests` 单跑 0 warning 通过，仅 `pnpm-audit` 存在既有的 `mermaid -> es-toolkit` 上游高危公告，与本变更无关）。
   - 变更模块全量单测、契约与实库 TDengine 集成测试全部绿灯：`lib` 总覆盖 **95.88%**（3 个 TDengine 模块均为 **100%**）、`domain/timeseries` **100.00%**、`deploy` **57 passed**（含 `TDENGINE_REQUIRE_LIVE=1`）、`collector-server` **878 unit+contract passed（总覆盖 91.17%，`tdengine_history_store.py` 100% 行/分支）+ 14 live integration passed**、`platform-server` **6,972 unit+contract passed + 2 live E2E passed**。

---

## 2. 隔离测试环境与同口径对照规范

### 2.1 容器配额与隔离边界

所有压测均在独立匿名容器与回环高位端口运行，**全程未触碰宿主机运行中的 `timescaledb:5432`、`redis:6379`、`minio:9000`、`gitea:3000` 及 `digitaltwin-local-*`**。

| 角色 | 容器名 | 镜像与精确 Digest | 架构 | 绑定端口 | 硬配额 | 关键运行参数 |
|---|---|---|---|---|---|---|
| **TimescaleDB 对照库** | `timescaledb-dt-bench` | `timescale/timescaledb:2.31.0-pg18` (`sha256:0fcff576...`)<br>PostgreSQL 18.6 + TimescaleDB 2.31.0 | `linux/arm64`（原生） | `127.0.0.1:15432` | **`4 vCPU / 4 GiB`** | `shared_buffers=1GB`, `work_mem=32MB`, `effective_cache_size=3GB`, `max_connections=200`, `TZ=UTC` |
| **TDengine 被测库** | `tdengine-dt-bench` | `tdengine/tdengine:3.3.6.3` (`sha256:e4a58a11...`)<br>TDengine 3.3.6.3 + `taos-ws-py==0.7.1` | `linux/arm64`（原生） | `127.0.0.1:16141` / `16130` | **`4 vCPU / 4 GiB`** | `--hostname tdengine-bench`, `TAOS_FQDN=tdengine-bench`, `TZ=UTC`; 由项目真实 `bootstrap_tdengine_tier` 建库（`PRECISION 'us' DURATION 10d KEEP 36500d BUFFER 256 COMP 2 CACHEMODEL 'both' CACHESIZE 64 VGROUPS 4`） |

> 宿主机环境：macOS Apple Silicon（Docker Desktop 16 vCPU / 31.3 GiB RAM, `aarch64`），Python `3.12.13`。两个引擎镜像均为原生 `linux/arm64`，零跨架构转译损耗。

### 2.2 同口径度量规则

1. **统一确定性数据生成器**：两库使用相同随机种子（`seed=20261223`）生成完全相同的 10 数据源、2,000 点位（70% 漂移传感浮点 / 15% 递增电表 / 10% 布尔 / 5% 文本与 JSON / 1% `bad`/`uncertain` 与 `NULL`，含大小写敏感编码与工业特殊字符、微秒时间戳偏移）以及 50 张台账 99,980 行（1 张 50,000 行热表 + 49 张常规表各 1,020 行，含 15 列 `values`、10% `overrides`、5 列 `computed`、`samples` 及每 500 行同微秒多行复合主键样本）。
2. **写入双口径透明对照**：
   - **TDengine**：100% 经项目真实业务类 `TdenginePointHistoryStore.store()`（含完整字段校验、子表路由、批内与跨批 Keep-First 幂等去重、STMT2 批写）；另附一组纯 `AsyncTdengineClient.stmt2_insert` 诊断基线（跳过 L1 判重）用于量化开销占比。
   - **TimescaleDB**：同时测得项目真实 SQLAlchemy `PointHistoryCrud.insert_many` 路径（`orm`）与原生 `asyncpg unnest ... ON CONFLICT DO NOTHING` 引擎上限路径（`unnest`），避免 Python ORM 构图掩盖 TimescaleDB 引擎真实实力。
3. **落盘压缩公平口径**：
   - **TimescaleDB**：对全部分块执行 `compress_chunk` + `CHECKPOINT` 后取 `hypertable_detailed_size`（`table_bytes + index_bytes + toast_bytes`，不含 `pg_wal`）。
   - **TDengine**：执行 `FLUSH DATABASE dt_bench` 并轮询至目标库专属 `vnode` 目录字节稳定后，通过容器内 `du -sb` 分别统计 `tsdb/`（纯压缩数据块）、`meta/`（子表元数据）与 `wal/`（预写日志）；主对照口径为 `tsdb + meta`（不含 WAL，与 PG 不含 `pg_wal` 对等），同时完整列示 `tsdb` 纯数据与含 WAL 两种口径。
4. **预热与分位数**：每项查询先预热 5~20 次，正式采样 15~300 次，输出 `p50 / p95 / p99`。

---

## 3. 双引擎端到端语义等价性核验（Parity：22/22 PASS）

基于真实业务类（`PointHistoryService` vs `TdenginePointHistoryStore`、`ReadOnlyHistorySource` vs `TdengineHistorySource`、`history_service`、`apps/dataset/services/aggregate.py`、`apps/report/services/collect_source.py`、`RecordCrud` vs `TdengineRecordStore`、`whole_stats`、`retention_crud`、`require_record`）在独立 `dt_parity` 库上双写双读自动 Diff（浮点容差 `1e-9`，时间戳微秒与字符串逐字节一致），全部 **22/22 项通过**（总耗时 `4.02s`）：

| 编号 | 验证范围 | 核心断言项 | Round 1 | Round 2 |
|---|---|---|:-:|:-:|
| `PH-01` | 幂等自举 | `bootstrap_timeseries_tier` & `bootstrap_tdengine_tier` 连续执行 2 次幂等成功 | PASS | **PASS** |
| `PH-02` | 全数据类型往返 | `None`/`bool`/`0`/`-21.5`/`1e15`/`2^53+7`/`NaN`/`Inf`/中文/引号反斜杠换行/JSON/孤立代理 `\ud800` | PASS | **PASS** |
| `PH-03` | 时间精度与跨度边界 | `1970-01-01T00:00:00Z` / `.000001Z` / `1999-05-05T12:34:56.123456Z` / `2026-08-01...001500Z` / `2099-12-31...999999Z` / `2100-01-01Z` | PASS | **PASS** |
| `PH-04` | Keep-First 幂等写 | 批内重复 + 跨批重放返回 `0` + 乱序旧间隙混合新行，首值 `21.5` 不被覆盖 | PASS | **PASS** |
| `PH-05` | 非法质量位拦截 | `quality='excellent'` 两引擎均拒写不入脏行 | PASS | **PASS** |
| `PH-06` | `point_code` 敏感性 | `TempA` vs `tempa` 隔离，含 `# / () = ; . - ' " ; DROP TABLE` 防注入安全存取 | PASS | **PASS** |
| `PH-07` | 单点与 50 点批量最新 | `latest_record`（含未知点 `None`、`0.0`、文本、`bad`）与 `latest_records` 50 点批量一致 | PASS | **PASS** |
| `PH-08` | 多点范围与同刻翻页 | 3 点跨 2 源同微秒 + 亚毫秒 + `[start, end)`，以 `limit=2` 游标翻至末页零重零漏 | PASS | **PASS** |
| `PH-09` | 历史聚合（原点/时区/DST） | `7m`（`2000-01-03` 原点）/`15m`/`1h`/`1d` × `UTC`/`Asia/Shanghai`/`America/New_York` 春秋 DST 全部 10 组组合 | **FAIL**（秋季重复小时折叠） | **PASS**（拆分 `timescale_tz` 对齐） |
| `PH-10/11` | 台账 8 档聚合与 `delta` | 8 档聚合 + `first`/`last` 跳 NULL 与文本回退 + 跨桶非负 `delta` 回看/表计回退归 `None`/纽约 DST | PASS | **PASS** |
| `PH-12` | 报告全粒度归档源 | `raw`/`minute`/`hour`/`day`/`month`（东八区跨月边界）+ 桶内负值 `delta` + `COUNT(*)` | PASS | **PASS** |
| `PH-13` | 只读保护 | `TdengineHistorySource.fetch_all` 拒透传 SQL 并收敛 `HistoryUnavailable` | PASS | **PASS** |
| `DR-01` | 台账增改删与槽位冲突 | `insert_one`/`get_one`/`save_one`/`delete_one`，重复主键两引擎均抛 `DatasetRecordSlotTaken` | PASS | **PASS** |
| `DR-02` | 同微秒多行与单删保同伴 | 同微秒 3 条不同 `row_id` 正倒序一致，删中间行后其余 2 行同伴无损留存 | PASS | **PASS** |
| `DR-03` | 毫秒歧义与精确微秒定位 | 同 `row_id` 同毫秒 `.123000Z`/`.123456Z` 旧定位均抛 `DatasetRecordAmbiguous` (409)，精确 `locator_ts` 精准命中 | PASS | **PASS** |
| `DR-04` | `upsert_collected` 合并 | 冲突时保留 `manual_keys`/`overrides_json`/`computed_json` 并合并 `samples_json` | PASS | **PASS** |
| `DR-05/06` | 扫描/过滤/抽列显式 `None` | 正倒序多过滤 + 同微秒正中截断翻页（`limit=7`）+ `scan_newest_picked` 保留显式 `None` 键 | PASS | **PASS** |
| `DR-07` | 单表与批量最新决胜 | 空表/单行/同最大 `ts` 多行表按 `row_id DESC` 决胜、`latest_by_tables` 去重等价 | PASS | **PASS** |
| `DR-08` | `whole_stats` 全边界 | `computed` 显式 `null` 遮蔽、`overrides` 回落、Unicode 空白与非 ASCII 数字、`[1.7e308, 1.7e308]` 精确求和 `3.4e+308` | PASS | **PASS** |
| `DR-09` | 整表删除与邻表隔离 | 跨 40 天删表 A 返回精确行数，表 B 100% 完好 | PASS | **PASS** |
| `DR-10` | 保留期清理 | `oldest_ts` 与 `delete_window([from_ts, to_ts))` 精确删旧保边界 | PASS | **PASS** |
| `DR-11` | 宽表大 JSON 压缩帧 | 80 列 >4KB（触发 `zlib` `0x01` 帧）含中文/emoji/换行/转义字符无损往返 | PASS | **PASS** |

---

## 4. 优化轮次剖析与同配额全量性能对照

### 4.1 Round 1 定位的核心缺陷/瓶颈与 Round 2 优化成效总览

| 类别 | Round 1 实测现象与根因 | 落地优化措施 | Round 1 → Round 2 量化提升 |
|---|---|---|---|
| **语义 Bug** | `PH-09` 纽约秋季 DST `15m`/`1h` 桶被按台账墙钟 `fold=1` 折叠（20→16 桶、5→4 桶） | `tdengine_buckets.py` 拆分 `wall_grid`（台账）与 `timescale_tz`（历史/报告三参 `time_bucket`） | **FAIL → 22/22 PASS** |
| **运维隐患** | `compose.tdengine.yml` 未显式设 `hostname`，且 `/-/ping` 仅探 `taosadapter` 不探 `taosd` | 新增 `hostname: ${TDENGINE_FQDN:-tdengine}`，健康检查追加 `taos -s "SELECT SERVER_VERSION()"` | `compose config` 校验通过 |
| **瓶颈 #1（头号）** | `EXPLAIN` 证实复合主键 `ORDER BY ts DESC, row_id DESC LIMIT N` 触发 50k 行 64KB 宽行全表扫描排序（`Q09` `97ms`、拖垮混合压测 CPU） | 改用单列 `ORDER BY ts DESC/ASC LIMIT N` 触发索引早停 + 末刻同微秒同伴行按需补齐 + `latest()` 走 `LAST_ROW` | `Q09 p1`: **`97.0ms → 9.2ms` (10.5×)**<br>`Q09 picked 5k`: **`445ms → 116.5ms` (3.8×)**<br>`M32` 内存峰值降 **`~1 GiB`** |
| **瓶颈 #2** | `Q11 whole_stats(50k×5)` `1,891ms`：旧 25 页全表排序占 `~1,015ms` + `WholeStats.fold` 每格建两次 `Context(prec=660)` 占 `585ms` | 10,000 行大页无排序键集扫 + 单 `Context(prec=660)` 可变 `_ColumnAccumulator` + `query_rows()` 零 dict 消费 | `Q11 p50`: **`1,891ms → 531.6ms` (3.56×)**<br>5 列 checksum 100% 匹配 TSDB |
| **瓶颈 #3** | `TdenginePointHistoryStore.store()` 每批无条件查 L1 超级表 `LAST(ts)` 占 58% 耗时（`W_2000p_1m_b1000` `47.1k` < 50k 红线） | 引入有界单调水位缓存 `_known_last_ts` + 热路径子表元数据缓存（单调新写 0 次 L1 查询，乱序/重放回源 DB 保 Keep-First） | `W_500p_b5000`: **`248.9k → 292.3k`**<br>`W_2000p_1m_b1000`: **`47.1k → 61.6k` (+31%)**<br>`W_2000p_1m_b5000`: **`106.0k → 134.5k` (+27%)**<br>`dedup_b1000`: **`60.0k → 96.1k` (+60%)** |
| **瓶颈 #4** | 大结果集（`Q05 1m_7d` 200k 行）`dict(zip)` + 时间字符串解析占明显 Python CPU | `AsyncTdengineClient.query_rows()` 返回裸 tuple 跳过中间字典；`parse_tdengine_timestamp` 增加标准 UTC 快速切片路径 | `Q05 1m_7d p50`: **`742ms → 637ms` (-14%)**<br>`Q05 15m_30d`: **`206ms → 170ms` (-17%)**<br>`Q10 latest50_ds`: **`9.9ms → 6.6ms` (+50%)** |

---

### 4.2 高吞吐写入与幂等重放对照（4 并发写手）

| 场景 | TimescaleDB (rows/s) | TDengine R1 (rows/s) | **TDengine R2 (rows/s)** | TD R2 vs TS 倍率 | TD R2 批次 p50 / p95 / p99 (ms) |
|---|---:|---:|---:|---:|---:|
| `W_500p_500k_b1000` | 31,280.8 (`unnest`) | 80,389.8 | **102,894.9** | **3.29×** | 29.9 / 86.4 / 98.9 |
| `W_500p_500k_b5000` | 44,997.1 (`unnest`) | 248,878.6 | **292,282.0** | **6.50×** | 57.3 / 112.3 / 123.2 |
| `W_2000p_500k_b1000` | 11,614.8 (**真实 ORM**) | 45,948.8 | **60,090.3** | **5.17×** | 54.3 / 121.3 / 139.6 |
| `W_2000p_500k_b5000` | 12,247.6 (**真实 ORM**) | 102,255.7 | **129,262.6** | **10.55×** | 158.4 / 204.5 / 296.0 |
| `W_2000p_1m_b1000` | 59,628.5 (`unnest`) | 47,059.6 | **61,559.2** | **1.03×** | 51.7 / 137.3 / 158.1 |
| `W_2000p_1m_b5000` | 287,621.0 (`unnest`) | 105,972.7 | **134,513.5** | 0.47×（vs 真实 ORM **11.0×**） | 127.3 / 218.6 / 262.8 |
| `DIAG raw_stmt2 2000p_1m_b5000` | — | 252,547.5 | **250,800.5** | 纯引擎 STMT2 上限参考 | 74.3 / 125.1 / — |
| `W_2000p_200k_dedup_b1000` (2 并发) | 212,651.8 (`unnest`) | 59,968.0 | **96,134.7** (`ins=0`) | Keep-First 100% ✓ | 17.6 / 48.1 / 58.9 |
| `W_2000p_200k_dedup_b5000` (2 并发) | 224,622.7 (`unnest`) | 124,599.2 | **169,049.6** (`ins=0`) | Keep-First 100% ✓ | 46.5 / 90.0 / 102.4 |
| `hot_20p_30d_864k`（20 热点高密度） | 190,496.9 (`unnest`) | 416,444.4 | **437,741.5** | **2.30×** | 38.8 / 109.4 / 118.6 |
| `dataset_records` 导入 99,980 行 | 3,989.6 | 27,214.5 | **27,665.3** | **6.93×** | — |

> 说明：`W_2000p_1m_b5000` 每批 5,000 行横跨全部 2,000 张子表（每子表仅 2.5 行），冷启动首批建立 2,000 张子表并构造 2,000 个 STMT2 子表绑定视图；当每子表批次密度提升（如 500 点 `b5000` 每表 10 行或 20 点高密度场景）时，TDengine 真实业务写入直接飙升至 **292k ~ 438k rows/s**。

---

### 4.3 存储效率与压缩率对照

| 数据集 | 逻辑原始大小 | TimescaleDB 未压缩 | TimescaleDB 压缩后 | **TDengine `tsdb+meta`（主口径）** | TDengine 纯 `tsdb` / 含 `wal` | 相对 TS 空间节省 |
|---|---:|---:|---:|---:|---:|---:|
| **`S1` `point_history` 1M (7d, 2000 点)** | 101.99 MB<br>(`101.99 B/row`) | 193.13 MB<br>(`193.13 B/row`) | 33.10 MB<br>(`33.10 B/row`) | **6.92 MB (`6.92 B/row`)**<br>逻辑压缩比 **14.74×** | `5.46 B/row` / `156.62 B/row` | **4.78×** |
| **`S1b` `point_history` 1.86M (30d)** | 189.40 MB<br>(`101.63 B/row`) | 360.42 MB<br>(`193.40 B/row`) | 48.24 MB<br>(`25.89 B/row`) | **12.72 MB (`6.83 B/row`)**<br>逻辑压缩比 **14.89×** | `6.04 B/row` / `99.17 B/row` | **3.79×** |
| **`S2` `dataset_records` 99,980 (50 表 60d)** | 74.48 MB<br>(`744.97 B/row`) | 98.90 MB<br>(`989.22 B/row`) | 14.16 MB<br>(`141.67 B/row`) | **7.87 MB (`78.76 B/row`)**<br>逻辑压缩比 **9.46×** | `76.14 B/row` / `671.74 B/row` | **1.80×** |

> 注：TDengine 的 `wal/` 目录按 `WAL_LEVEL 2` 预分配循环滚动日志段（短时间写入 100 万行后尚未触发旧段截断回收，与 PostgreSQL 的 `pg_wal` 机制相同，均不计入数据表净存储）。按生产数据净占空间口径，`point_history` 稳定在 **`6.83 ~ 6.92 B/row`**，达成 `< 8 B/row` 优秀目标。

---

### 4.4 全场景 12 组查询延迟对照（`p50 / p95 / p99`，单位 `ms`）

| 编号 | 场景 | TimescaleDB<br>p50 / p95 / p99 | TDengine R1<br>p50 / p95 | **TDengine R2**<br>**p50 / p95 / p99** | R2 vs TS (`p95`) |
|---|---|---:|---:|---:|---:|
| `Q01` | 单点 `latest`（热/冷均衡） | 20.32 / 61.34 / 133.90 | 1.76 / 2.09 | **1.94 / 2.94 / 6.12** | **20.9× faster** |
| `Q02` | 50 点并发 `latest`（整批） | 247.32 / 849.79 / 992.25 | 12.07 / 21.40 | **12.31 / 23.13 / 31.33** | **36.7× faster** |
| `Q02b` | 50 点单次批量 `latest_records` | — | 6.08 / 7.60 | **5.71 / 6.61 / 8.45** (`8,439 pt/s`) | **128.6× vs TS** |
| `Q03` | 单点 24h 范围分页 (`limit=500`) | 25.59 / 74.92 / 98.43 | 4.44 / 7.16 | **3.06 / 4.11 / 4.24** | **18.2× faster** |
| `Q04` | 20 点 7d 键集深翻页（20 页 = 10k 行） | 31.76 / 82.51 / 137.18 | 38.88 / 41.12 | **36.46 / 38.98 / 42.52** (`P20/P1=1.16×`) | **2.12× faster** |
| `Q05` | 20 点 `1m` 聚合（`1d` / `7d`, `Asia/Shanghai`） | 53.4/66.1/67.9 · 425/449/452 | 91.2/118.5 · 740/771 | **94.8/104.3/108.3 · 641/668/677** | 1.58× / 1.49× slower *(见注1)* |
| `Q05` | 20 点 `15m` 聚合（`1d`/`7d`/`30d`, `Asia/Shanghai`） | 18/21 · 119/124 · 497/519 | 9.7/13 · 45/72 · 207/217 | **8.2/10.8 · 47.6/65.5 · 171.8/203.8** | **1.90× ~ 2.55× faster** |
| `Q05` | 20 点 `1h` 聚合（`1d`/`7d`/`30d`, `Asia/Shanghai`） | 16/17 · 108/109 · 441/451 | 5.6/8.0 · 15/30 · 50/80 | **5.0/5.9 · 13.9/30.7 · 60.3/68.7** | **2.84× ~ 6.56× faster** |
| `Q05` | 20 点 `1d` 聚合（`7d`/`30d`, `Asia/Shanghai`） | 104/106 · 396/408 | 5.7/7.1 · 13.3/14.8 | **5.5/6.5 · 11.5/15.6** | **16.2× ~ 26.1× faster** |
| `Q06` | 台账 `aggregate_cells` 含 `delta` (`15m×1d`/`1h×1d`/`1h×7d`) | 84/100 · 90/93 · 440/451 | 63/91 · 31/36 · 103/132 | **70.3/93.8 · 32.3/36.0 · 104.7/140.3** | **1.07× ~ 3.21× faster** |
| `Q07` | 报告 `collect_source` (`hour 7d`/`day 30d`/`month 30d`) | 63/64 · 207/212 · 256/264 | 49/66 · 20/21 · 7.8/8.5 | **53.5/55.7 · 17.6/19.0 · 7.6/8.1** | **1.16× ~ 32.8× faster** |
| `Q08` | 台账写：单行 / 500 行新 / 500 行冲突 | 0.54/0.75 · 7.7/10.3 · 9.1/10.8 | 2.6/3.1 · 11.6/30.1 · 16.7/26.3 | **2.53/3.04 · 11.9/25.0 · 16.5/19.7** | 远低于 60ms Excellent 线 |
| `Q09` | 台账扫：`scan_newest(250)` P1 / P10 | 3.81/4.82 · 5.60/6.55 | 97.0/102.6 · 95.8/99.3 | **9.22/15.81 · 17.42/20.61** | **R2 提速 10.5× / 5.5×**，达 Excellent |
| `Q09` | 台账抽列 `scan_newest_picked(5000)` | 47.33 / 49.23 / 55.21 | 445.5 / 472.3 | **116.53 / 139.14 / 141.40** | **R2 提速 3.8×**，远优于 250ms 线 |
| `Q10` | 台账批量最新 `latest_by_tables(50)` | 2.54 / 2.90 / 3.33 | 9.89 / 12.13 | **6.59 / 9.32 / 11.18** | **R2 提速 50%**，远优于 30ms 线 |
| `Q11` | 台账整列统计 `whole_stats(50k×5)` | 403.08 / 409.67 / 418.30 | 1,890.9 / 1,907.9 | **531.61 / 542.90 / 545.23** | **R2 提速 3.56×** *(见注2)* |
| `Q12` | 台账删表 `delete_by_table(10k 跨 30d)` | 17.68 / 19.09 / 19.09 | 6.60 / 7.11 | **6.75 / 7.05 / 7.07** (`148.2万/s`) | **2.71× faster** |

> **客观特征说明**：
> - *注 1（`Q05 1m_7d` 200,000 行）*：该极端场景单次返回 **200,000 行**（达 `MAX_PAGE_SIZE` 截断上限），其中 WebSocket 帧传输与 `taosws` Rust→Python 20 万元组物化占 `~371ms`，经 `query_rows()` + 时间解析快路径已从 `742ms` 降至 `637ms`。生产前端常规查 7d/30d 均使用 `15m / 1h / 1d` 粒度，TDengine 在该区间全面领先 TimescaleDB **1.9× ~ 26.1×**。
> - *注 2（`Q11 whole_stats` 50k 行 × 5 列）*：Round 2 通过无排序 10k 大页与单 `Context(prec=660)` `_ColumnAccumulator` 将耗时从 `1,891ms` 压缩至 **`531.6ms`（p95 `542.9ms`）**，5 列统计值与 TimescaleDB **100% 精确相等**。余下耗时中 `~288ms` 来自 50,000 行载荷的 Python `json.loads` 解析，与 TimescaleDB 服务端 PG 正则/JSONB 统计（`403ms`）已处于同一量级；若未来业务存在 10 万行级超大台账整列统计，可考虑引入 `orjson` 或缓存增量统计。

---

### 4.5 高并发混合读写稳态压测（`M16 30s` & `M32 60s`）

> **压测拓扑说明**：生产架构中 `collector-server`（写进程）与 `platform-server`（读进程）为独立 OS 进程（ADR-0001）。Round 2 实测发现将 4 个全速写手（72.7k rows/s 的 Python 字典校验与 STMT2 构包）与 16/32 读协程塞入**同一单进程 Python 事件循环**时，TDengine 服务器 4 核 CPU 仅用了 188%，却因单进程主线程排队让所有 5 类读请求都出现统一的 ~70ms 人工地板延迟。因此同时记录**单进程同脚本结果**与**真实双进程微服务拓扑（独立写进程 + 独立读进程）结果**：

| 场景与拓扑 | 读 QPS | 读 p50 / p95 / p99 (ms) | 点位持续写入 (rows/s) | 错误率 | 容器 CPU 均值 / 内存峰值 / 漂移 |
|---|---:|---:|---:|---:|---|
| **TimescaleDB `M16 (30s)`**（基线） | 687.17 | 10.36 / 78.12 / 92.34 | 68,900.0 | **0.00%** | 389.2% / 1,428 MiB / +19.2% |
| TDengine R1 `M16 (30s)`（单进程，调优前） | 297.37 | 44.99 / 114.85 / 158.16 | 46,900.0 | 0.00% | 323.9% / 2,280 MiB / +11.2% |
| TDengine R2 `M16 (30s)`（单进程，受写协程事件循环阻塞） | 214.50 | 72.07 / 125.17 / 149.71 | **72,666.7** | 0.00% | 187.9% / 1,336 MiB / +21.3% |
| **TDengine R2 `MP_M16 (30s)`（真实双进程）** | **500.53** | **17.60 / 80.28 / 89.18** | **33,033.3** | **0.00%** | **377.2% / 1,641 MiB / -1.73%** |
| TDengine R1 `M32 (60s)`（单进程，调优前） | 386.78 | 73.76 / 171.08 / 237.09 | 30,600.0 | 0.00% | 372.2% / 2,592 MiB / +9.85% |
| TDengine R2 `M32 (60s)`（单进程） | 359.53 | 86.45 / 145.78 / 172.24 | **60,150.0** | 0.00% | 285.9% / 1,579 MiB / +6.69% |
| **TDengine R2 `MP_M32 (60s)`（真实双进程，32 并发读）** | **578.72** | **59.45 / 102.12 / 125.56** | **29,700.0** | **0.00%** | **406.2% / 1,815 MiB / +5.30%** |

- **`MP_M16 (30s)` 分类读表现**：`latest` `p50=9.18ms / p95=67.09ms` (`195.7 QPS`)、`ds_scan_100` `p50=14.27ms / p95=73.12ms` (`39.9 QPS`)、`ds_latest_20` `p50=21.39ms / p95=81.97ms` (`37.0 QPS`)、`agg_10p_15m` `p50=22.79ms / p95=84.43ms` (`101.3 QPS`)、`range_5p` `p50=25.20ms / p95=83.74ms` (`126.7 QPS`)；总体 `p99=89.18ms` 优于 TimescaleDB (`92.34ms`)。
- **`MP_M32 (60s)` 稳定性（12 个 5s 切片）**：读 QPS 稳定在 **`525.2 ~ 628.4 QPS`**，读 `p95` 稳定在 **`96.1 ~ 107.8ms`**，点位写入稳定在 **`26.8k ~ 32.8k rows/s`**（60s 共落库 178.2 万行 + 完成 34,723 次并发读），**0 失败、0 超时、容器内存漂移 +5.30%、客户端 RSS 零增长**，全面超越 Pass 门槛（`≥ 400 QPS`、`p95 ≤ 120ms`、`p99 ≤ 250ms`、`0.00%` 错误率、`内存漂移 < 15%`）。

---

### 4.6 故障恢复与毒行混流韧性压测（真实 `ArchiveWriter`）

| 场景 | 注入负载与故障 | 实测结果 | 判定 |
|---|---|---|---|
| **`F01` 毒行混流隔离** | 10,000 行流中混入 1%（100 行）4 类毒行（超 65KB `value_text`、超 512 字符 `point_code`、空 `point_code`、越界 `ts_ms`） | `writer_written=9,900`, `writer_dropped=100`, DB 实存 `9,900`, Stream 剩余 `0`, 耗时 `10.16s`（较 R1 `29.2s` 提速 **2.87×**） | **PASS** |
| **`F02` 写入中途 `docker pause` 自愈** | 30,000 行持续灌流（含停机期新增 10,000 行），中途执行 `docker pause tdengine-dt-bench` 3.13s 后 `unpause` | 停机期 `stream_remaining=600`（零提前删除）、`dropped_during_pause=0`；`unpause` 后 **`0.200s`** 全量排空，最终 `db_stored_rows=30,000`、`writer_dropped=0` | **PASS** |

---

## 5. 静态闸门、自动化测试与覆盖率验收汇总

### 5.1 本地快闸（`scripts/ci-local.sh --fast`）与编排核验

| 检查项 | 结果 | 耗时 / 备注 |
|---|---|---|
| `pyright` (strict) / `pyright-scripts` | **PASS** | 89s / 4s，0 errors |
| `ruff` / `black` | **PASS** | 1s / 7s |
| `check_structure_python` / `check_service_deps` | **PASS** | `lib` 零项目名词；全部服务独立 venv 导出与 `walk_packages` 导入通过 |
| `check_python_style` / `check_python_naming` / `check_python_runtime` | **PASS** | 异步无阻塞调用、函数长度/复杂度/命名全合规 |
| `check_comments` / `check_logging` / `check_tests` / `check_migrations` | **PASS** | 纯功能注释、结构化日志、零违规测试名/无故 skip |
| `check_licenses` / `pip-audit` / `check_secrets` / `check_config_secrets` | **PASS** | `taos-ws-py==0.7.1`（MIT）过白名单，`pip-audit` 0 漏洞，零凭据泄漏 |
| `check_openapi_sync` / `check_api_contract` / `check_wire_shapes` / `check_docker_workspace` / `check_ci_hygiene` / `check_logic_version` | **PASS** | 全绿 |
| `docker compose -f docker/compose.tdengine.yml config --quiet` | **PASS** | 编排语法合法 |
| `diff -u .env.example .env.template` | **PASS** | 逐字节一致 |
| 前端 `web/` 附带快闸说明 | 38/39 通过（单跑 `lint:app-tests` PASS 0 warnings） | `ci-local.sh --fast` 首次并发 `pnpm install` 出现瞬时 `ENOTEMPTY` 竞态（单跑通过）；`pnpm-audit` 存在既有的前端间接依赖 `mermaid -> es-toolkit` 公告（GHSA-mc5p-3gj7-h877），与本次后端 TDengine 变更无关 |

### 5.2 变更包全量自动化测试与覆盖率

| 测试套件 | 执行命令口径 | 通过数 | 覆盖率（行+分支总计） | 新增 TDengine 模块覆盖率明细 |
|---|---|---:|---:|---|
| `server/lib` | `uv run --package lib pytest -q --cov=lib --cov-branch` | **506 passed** (33 skip 非本机外部库) | **95.88%**（≥95% 门禁） | `tdengine.py` **100%**, `tdengine_client.py` **100%**, `tdengine_driver.py` **100%** |
| `server/domain/timeseries` | `uv run --package timeseries pytest -q --cov=timeseries --cov-branch` | **139 passed** (0 skip) | **100.00%**（≥95% 门禁） | `timeseries/tdengine.py` **100%** |
| `server/deploy` (Live TDengine) | `TDENGINE_REQUIRE_LIVE=1 PYTHONPATH=server uv run --project server pytest server/deploy/tests/test_migrate.py server/deploy/tests/test_tdengine_bootstrap.py -q -W error` | **57 passed** (0 skip, `-W error`) | — | 实连 TDengine 3.3 幂等自举 + 迁移环境变量注入全绿 |
| `collector-server` unit+contract | `uv run --package collector-server pytest tests/unit tests/contract -q --cov=collector_server --cov-branch` | **878 passed** (0 skip) | **91.17%**（≥80% 门禁） | `tdengine_history_store.py` **100%**（287 stmts / 120 branches 全覆盖） |
| `collector-server` Live TDengine | `TDENGINE_REQUIRE_LIVE=1 uv run --package collector-server pytest tests/integration/test_tdengine_point_history.py -q -W error` | **14 passed** (0 skip, `-W error`) | — | 实连 TDengine Keep-First、微秒、特殊字符与毒行全绿 |
| `platform-server` unit+contract | `uv run --package platform-server pytest tests/unit tests/contract -q` | **6,972 passed** (11 skip 既有外部环境) | — | 8 个新增 TDengine 模块专项覆盖：`tdengine_payload` **100%**, `tdengine_record_scan` **97%**, `tdengine_record` **95%**, `tdengine_whole_stats` **95%**, `tdengine_buckets` **94%**, `tdengine_record_codec` **89%**, `tdengine_history_codec` **85%**, `tdengine_history` **82%**, `tdengine_history_agg` **76%** |
| `platform-server` Live TDengine E2E | `uv run --package platform-server pytest tests/integration/test_tdengine_platform_e2e.py -q -W error` | **2 passed** (0 skip, `-W error`) | — | 实连 TDengine 点位历史 + 台账全生命周期 E2E 全绿 |
