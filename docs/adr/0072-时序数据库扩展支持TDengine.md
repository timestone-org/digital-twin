---
status: accepted
date: 2026-12-22
---

# ADR-0072：时序数据库扩展支持 TDengine 3.3

在既有 PostgreSQL/TimescaleDB 时序存储与独立三库配置体系之上，时序存储层新增
TDengine 3.3（`TIMESERIES_ENGINE=tdengine`，基线镜像 `tdengine/tdengine:3.3.6.3`）
作为一等内置时序引擎，同时承载采集点位历史（`collect_point_history`）与台账时序记录
（`platform_dataset_records`）两类工作负载，既可与 MySQL 关系库组合部署，也可与
PostgreSQL 关系库独立分库部署，原有 TimescaleDB 路径与单测契约保持完全不变。

连接驱动选用官方纯 Rust 预编译 WebSocket 客户端 `taos-ws-py==0.7.1`（MIT 许可，
`cp38-abi3` 跨架构轮子覆盖 Linux x86_64/aarch64、macOS 与 Windows），零 `libtaos`
C 动态库编译与部署负担。`TdengineAdapter`（`name="tdengine"`、`default_port=6041`、
`has_sqlalchemy_engine=False`）与异步连接池客户端 `AsyncTdengineClient` 全部收口在
`server/lib/src/lib/db/timeseries/`，严守 `lib` 零项目名词红线（[ADR-0004](0004-server分三层且domain承载领域共享包.md)）
并把 `taosws` 第三方导入完全隔离在客户端边界内；客户端以专属有界线程池与独占连接池
执行查询与 STMT2 批写，规范注入 `timezone=UTC` 与超时参数，仅对幂等读在失效连接上
做单次重连重试，写操作严禁隐式重试。

两类超级表共用单一 `TIMESERIES_DB` 数据库并以域前缀隔离属主写入边界（采集写独占
`collect_point_history`，平台只读点位历史并读写 `platform_dataset_records`，延续
[ADR-0003](0003-一库多schema且写独占读放行.md) 写隔离口径），不拆分双库以避免破坏既有
`TIMESERIES_DB` 部署契约与双库授权复杂度——TDengine 3.3.6.3 已移除 2.x 的库级
`UPDATE 0/1/2` 与 `CACHELAST` 语法，两类负载均依赖 `PRECISION 'us'`（保障微秒级游标与
定位）、`KEEP 36500d`（允许 `1970-01-01` 至 `2100` 年历史测试与回填时间且不设全局
自动淘汰）、`COMP 2`、`CACHEMODEL 'both'`、`CACHESIZE 64` 与 `WAL_LEVEL 2`；建库与
建超级表由单一部署作业 `server/deploy/tier_bootstrap.py` 幂等完成（[ADR-0058](0058-数据库迁移由单一部署作业调度.md)）。
子表确定性命名契约收口于 `domain/timeseries`：点位子表取大小写敏感的
`cph_<sha256(source_id:point_code)[:32]>` 以安全兼容特殊字符与大小写区分，台账子表取
双射 `pdr_<table_id.hex>`。

采集写侧在 `collector-server` 提供 `TdenginePointHistoryStore` 实现 `HistoryStore`
协议：因 TDengine 3.3 默认同主键覆盖，写入端显式校验质量位后先做批内 Keep-First 去重，
再以超级表 `LAST(ts)` 内存缓存快路径跳过单调新写、仅对乱序或重投窗口做精确碰撞剔除，
保证与 PostgreSQL `ON CONFLICT DO NOTHING` 等价的首值保留与新增计数口径；数据类错误
（`TdengineError.is_data_error`）纳入 `ArchiveWriter` 毒行隔离；独立 TDengine 关停钩子
排在 `archive_writer` 之后、`redis` 之前，单库 PostgreSQL 保持原 8 钩子不变。

平台点位历史四路只读消费（历史分页/最新/聚合、台账 8 档聚合含跨桶 `delta`、报告原始及
分/时/日/自然月聚合、大屏质检）通过 `StructuredHistoryReader` 协议接入
`TdengineHistorySource`，避免脆弱的 PostgreSQL SQL 文本转译并零侵入兼容既有假件单测。
实测表明 TDengine `INTERVAL` 按服务端 UTC 切桶且仅支持非负偏移，因此按三档策略实现
100% 语义等价与下推：固定偏移区间按 `2000-01-03` 墙钟原点计算微秒偏移直接原生
`PARTITION BY tbname INTERVAL(w, off)` 下推；报告自然月按业务时区月界切分逐月下推；
跨越夏令时跳变的窗口按恒定偏移段下推并对极窄跳变边界按代数幺半群归并。单点最新直查
`LAST_ROW`（未建子表 `[0x2603]` 静默返回空）。

台账时序记录采用复合主键 `(ts TIMESTAMP, row_id VARCHAR(36) PRIMARY KEY)` 原生支撑
同微秒多条人工行与 `(ts, row_id)` 排序/决胜。鉴于 TDengine 3.3.6.3 不支持 `BLOB` 且
单行上限 64 KB，5 个 JSON 列经自适应原文/`zlib` 帧封装进 `payload VARBINARY(64000)`，
另冗余 `has_overrides` 与 `source` 标量列用于下推过滤；鉴于 TDengine `DELETE` 仅允许
纯时间窗口（`[0x2655]`），单行删除对同微秒同伴行采用「读同伴 → 删该微秒 → STMT2 回插
同伴」保障精准单删，整表删除退化为 O(1) `DROP TABLE IF EXISTS`，保留期清理用
`FIRST(ts)`（禁 `MIN(ts)`）与范围 `DELETE` 且跳过 PG 分块索引重建。台账读写经
`DatasetRecordStore` 协议与显式 `insert_one`/`save_one`/`save_many` 持久化收口，整列
统计流式复用 `WholeStats.fold()` 保持显式 `null` 遮蔽与高精度十进制语义一致，平台内
点位历史读池与台账读写池彼此隔离。

代价是 TDengine 不具备跨关系库与时序库的分布式 ACID 事务：台账单行操作仅写时序库或由
关系库元数据锁与幂等键保护，周期采集与回填在关系库水位推进前执行幂等写入，异常中断后
下拍可安全重跑；单条台账记录压缩后仍超过 64 KB 载荷时将显式拒写。
