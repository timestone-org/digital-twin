---
status: accepted
date: 2026-12-23
---

# ADR-0073：向量数据库扩展支持 Milvus 2.5

在既有 PostgreSQL/pgvector 向量存储与独立三库配置体系之上，向量存储层新增
Milvus 2.5（`VECTOR_ENGINE=milvus`，基线镜像
`milvusdb/milvus:v2.5.27@sha256:ea3b924dfb2129fa2daca569eab657b4fcebc4baaed5706cf30d51e19d99b0c9`，
Standalone 嵌入式 etcd + 本地存储模式 `ETCD_USE_EMBED=true`、`COMMON_STORAGETYPE=local`）
作为一等内置向量引擎，统一覆盖知识库向量索引（`ai-server/knowledge`）、平台采集点位语义索引
（`platform-server`）与助手长期记忆（`ai-server/assistant`）三类工作负载。Milvus 既可与
MySQL/TDengine 组合实现完全去 PG 化的三库分离部署，也可与 PostgreSQL 关系库独立分库部署；
原有 `pgvector` 与助手关系库 `bytea` 回退路径及既有测试契约保持 100% 不变。

传输协议选用 Milvus RESTful API v2（`POST http(s)://<host>:<port>/v2/vectordb/...`），
客户端底层基于纯异步 `httpx.AsyncClient`，并在 `server/lib/src/lib/db/vector/` 边界内以
`importlib.import_module("httpx")` 惰性装载——`ai-server`、`platform-server` 与迁移镜像所依赖的
`llmcore` 均已声明 `httpx>=0.28`，从而实现零新增第三方依赖、零 `uv.lock` 变更、不破坏未声明
`httpx` 服务（如 `auth-server`、`hierarchy-server`）的 `check_service_deps` 隔离导入闸门，并保持
100% `pyright strict`。`MilvusAdapter`（`name="milvus"`、
`backend_names=("milvus", "milvus+http", "milvus+https")`、`default_port=19530`、
`has_sqlalchemy_engine=False`、`max_dimensions=32768`）与异步客户端 `AsyncMilvusClient`
全部收口在 `server/lib/src/lib/db/vector/`，严守 `lib` 零项目名词与依赖分层红线
（[ADR-0004](0004-server分三层且domain承载领域共享包.md)）。客户端对幂等只读操作仅在传输连接
断开时执行最多一次重试，写操作与 DDL 遇超时或异常绝不隐式重试；所有请求携带客户端超时预算与
`Request-Timeout` 请求头，鉴权凭据经 `Authorization: Bearer <user>:<password>` 发送且绝不进入
URL、日志或异常文案。

三类工作负载共用单一 `VECTOR_DB` 逻辑数据库，并以域前缀严格隔离写属主边界，延续
[ADR-0003](0003-一库多schema且写独占读放行.md) 的写独占原则：`ai-server/knowledge` 独占写入
`dt_kb_*` 集合，`platform-server` 独占写入 `dt_point_*` 集合，`ai-server/assistant` 独占写入
`dt_assistant_*` 集合，彼此不跨属主写入或共享集合。不拆分为三座 Milvus 数据库以避免破坏既有
`VECTOR_DB` 单变量部署契约与多库权限运维复杂度。Milvus 建库与初始维度的平台、知识库集合由单一
部署作业 `server/deploy/tier_bootstrap.py` 幂等完成（[ADR-0058](0058-数据库迁移由单一部署作业调度.md)）；
因 Milvus 原生支持 1 至 32,768 任意维度浮点向量，各服务按维度命名独立集合（`_<dim>`）并在首次
写入新维度时经 `ensure_collection` 幂等建表、建索引与加载，彻底解除 pgvector 单精度 2000 维与
固定 1024/`halfvec(2048)` 双表结构的限制。

一致性口径按操作语义显式分层：因 RESTful API v2 为无状态 HTTP 协议，Milvus `"Session"` 级别
无法在独立 worker 写入与 API 读取的跨进程路径上保证写后立即可见；所有元数据核对、摄取暂存回读、
重嵌进度计数与待建游标及补算后首次校验（`query`、`get`、`count`）一律采用 `"Strong"` 一致性，
确保状态机与幂等游标绝对准确。对于面向在线查询的近似近邻检索（`search`），Milvus 2.5.27 实测
`"Strong"` 会触发约 400ms 的 RootCoord TSO timetick 等待下限（约 3 QPS），而 `"Bounded"`
可在约 6.4ms / 151–701 QPS 下稳定执行（吞吐提升约 62 倍，相较 pgvector 快 5.7–110 倍），配合
HNSW `ef >= 256` 兼顾高召回率与低延迟；因此 `AsyncMilvusClient` 构造默认保持 `"Strong"` 以守住
底层客户端强一致契约，而服务端配置组 `VectorDbSettings.vector_search_consistency`（环境变量
`VECTOR_SEARCH_CONSISTENCY`）默认采用 `"Bounded"`，并允许部署按需切回 `"Strong"` 以换取强一致
写后立即可见。

知识库工作负载（延续 [ADR-0045](0045-向量与关键词索引改为硬依赖.md) 与整库重嵌代次切换决策）在
Milvus 中维护三类按维度分表集合：`dt_kb_chunk_embeddings_<dim>` 与
`dt_kb_generation_embeddings_<dim>` 采用 `HNSW` + `COSINE`（`M=16, efConstruction=200`）并在
`base_id`、`embedding_model`、`generation_id`、`chunk_id` 上建立标量 `INVERTED` 索引；仅按主键与
标量过滤读取、从不做 ANN 检索的临时暂存集合 `dt_kb_ingest_vectors_<dim>` 采用 `FLAT` 索引以避免
无谓的 HNSW 构图开销。检索沿用「Milvus 过采样召回 → 关系库校验当前非历史修订分块」双阶段过滤，
屏蔽未发布与历史修订；整库重嵌 `remaining` 采用「关系库分块主键键集扫描 + Milvus 批量 `get`」
规避 Milvus 无 `ORDER BY` 及 16,384 偏移窗限制；级联清理通过 `lib.db.after_commit` 钩子仅在关系库
事务提交成功后执行，防止事务回滚误删线上可用向量。关键词检索继续留在关系库。

平台点位语义索引（延续 [ADR-0055](0055-点位语义检索归平台且对话实时卡片复用采集推送.md)）采用
维度无关元数据集合 `dt_point_embedding_meta`（携带 `source_id`、`content_hash`、`model_signature`、
`has_embedding`、`dimensions`、`updated_at_us` 与 2 维占位向量 `FLAT`/`IP`）与按维度分表的
`dt_point_embeddings_<dim>`（`HNSW`/`IP` + `model_signature`/`source_id` 标量 `INVERTED` 索引）
协同存储。批写遵循既有 CAS 覆盖守卫并采用「先写向量、再写元数据、最后异步清理跨维度旧向量」顺序；
混合检索在 Milvus 按 `model_signature` 与可选 `source_id` 过滤执行内积近邻召回，严格复核相似度
`>= 0.58` 与关系库最新 `content_hash` 后与关系库词法通道做倒数排名融合（RRF）；失败点位 60 秒
冷却、`:rebuild` 重建代次与失败重试、点位/数据源删除尽力清理以及 Milvus 不可达或超时自动降级为
纯关键词检索并显式标注口径均保持完全一致。

助手长期记忆（扩展 [ADR-0030](0030-助手建长期记忆的知识块表.md)）保持关系表
`assistant.knowledge_chunks` 作为正文、标题、来源与元信息的唯一真源，不引入新的关系库迁移。
当部署显式配置 `ASSISTANT_VECTOR_ENGINE=milvus` 及独立连接参数时，工具装配层经 `LongTermStore`
端口注入 `MilvusLongTermStore`，将向量写入 `dt_assistant_memory_embeddings_<dim>`（`HNSW`/`COSINE`
+ `scope`/`owner_id`/`embedding_space_id` 标量 `INVERTED` 索引），`memory.remember` 在嵌入或
Milvus 暂不可用时仍 fail-open 持久化关系正文并标明 `is_searchable=false`；`memory.search` 维持
单次最多惰性补算 20 条（含历史 `bytea` 向量零模型开销平滑迁移）、严格三元隔离过滤、关系库水合与
校验和复验，并在存在未补齐记录时如实设置 `is_complete=false`。未启用 Milvus 时，原有
`PgLongTermStore` 与 `bytea` 应用层相似度计算保持原样。

代价是 Milvus 与关系数据库之间不具备跨库分布式 ACID 事务：知识库删库/删文档/删源/换块的向量清理由
关系库提交后钩子执行，若进程在提交后钩子前崩溃或 Milvus 短暂抖动，可能残留极少量孤儿向量，检索路径
始终以关系库当前可见记录作权威过滤并由后台周期 `sweep` 回收；平台点位与助手记忆的偶发孤儿向量同理
被关系库水合与 `content_hash`/校验和守卫屏蔽，不产生错误召回。部署期须确保关系库、Milvus 节点与
模型维度配置一致；开启生产认证时须同步配置 `VECTOR_USER`/`VECTOR_PASSWORD` 与 Milvus RBAC。
