# Milvus 2.5 向量数据库扩展独立验收与性能压测报告

> **验收日期**：2026-12-23
> **验收角色**：独立测试与性能压测工程师（`vector-perf-qa`，全程零修改任何业务源码）
> **关联架构决策**：[ADR-0073](../adr/0073-向量数据库扩展支持Milvus.md)
> **验证边界声明**：本报告所有结论均来自 **本地隔离 Docker 容器真库实测**（`milvus-dt-bench` 与 `pgvector-dt-bench` 同配额 `4 vCPU / 4 GiB`）、**本地实连 Milvus 2.5.27 端到端集成测试（`MILVUS_REQUIRE_LIVE=1`）**、**跨引擎语义等价套件** 与 **本地专项单元测试/编排校验**；不包含尚未执行的 PR / `main` 正式 GitHub Actions CI 或现场生产环境部署实测结论。

---

## 1. 验收结论摘要

**综合结论：通过验收（Ready for Commit / PR）**。

本次独立验收采用两轮闭环验证（Round 1 真库摸底 + 缺陷/瓶颈定位打回 → 工程团队精准修复与调优 → Round 2 全新容器全量复验），核心核验结论如下：

1. **真实容器端到端与跨引擎等价性（Parity）**：
   - **全部 4 套真实 Milvus 2.5.27 集成测试（`MILVUS_REQUIRE_LIVE=1 -W error`）100% 通过**：`deploy`（6/6）、`platform-server`（1/1，含独立写者与全新读客户端）、`ai-server/knowledge`（1/1，含全新读客户端）、`ai-server/assistant`（1/1，含全新读客户端）。
   - **跨引擎语义等价套件 19/19（100%）通过**：覆盖知识库（`KB-01..KB-07` + `KB-FRESH`）、平台点位混合检索（`PT-01..PT-06` + `PT-FRESH`）与助手长期记忆（`AM-01..AM-03` + `AM-FRESH`）。1024 维余弦分数与 pgvector 偏差 `≤ 4.11e-8`（助手 `≤ 1.20e-8`），平台 RRF 混合排序与分数偏差 `< 1e-9`，事务回滚守卫、历史修订过滤、跨维度整库重嵌/重建与零模型开销 `bytea → Milvus` 迁移 100% 等价。
   - **Round 1 检出的 4 项真库缺陷/瓶颈已全部根治并复验通过**：
     - **`P0` 阻断缺陷**：全新 `AsyncMilvusClient` 实例（模拟生产 `ROLE=api` 独立进程）首次调用 `search()` 在真实 Milvus 2.5.27 REST v2 下 100% 崩溃（因 Milvus 返回实际主键名如 `chunk_id`/`point_id` 而非 `"id"`）→ 已修复为按需惰性解析并缓存主键字段，4 套实连 E2E 与 3 项 `*-FRESH` 用例 100% 绿灯。
     - **`P1` 性能瓶颈**：检索默认 `Strong` 一致性在 Milvus 2.5 下因等待 RootCoord TSO 与 timetick 屏障产生约 **`398 ms`** 固定延迟地板 → 已通过 `VectorDbSettings.vector_search_consistency`（默认 `"Bounded"`，元数据 `query`/`get`/`count` 与补算后回查仍保持 `"Strong"`）注入全部 3 个服务容器，生产默认单请求延迟降至 **`4.56 ~ 9.79 ms`**（**提速 41× ~ 87×**）。
     - **`P1` 召回调优**：知识库、平台点位与助手 HNSW 检索下限 `_EF_MIN` / `_HNSW_EF_FLOOR` 由 `64` 提升至 **`256`**，在真实聚类语料（10k/50k）达成 **`Recall@10 = 1.000`**，在极端各向同性低选择率（10%~20%）语料上 `Recall@10` 从 `0.873~0.915` 跃升至 **`0.951~0.972`**（额外延迟 `< 0.8 ms`）。
     - **`P2` 协议字段拼写**：`build_create_collection_payload` 中 `"enabledDynamicField"` 修正为 Milvus REST v2 规范字段 `"enableDynamicField"`，真库实测 `is_dynamic_field_enabled=True` 返回 `enableDynamicField=True`。
2. **同配额核心性能优势（`4 vCPU / 4 GiB RAM`，原生 `linux/arm64`）**：
   - **批量写入吞吐**：无宿主机争抢基线下，`10k × 1024-d` Milvus 写入 **`1,358.1 rows/s`**（`7.36s`，含 flush + HNSW `efConstruction=200` 构图端到端 `20.53s`），较 pgvector 线上带索引写入（`115.8 rows/s / 86.33s`）**快 11.7×（端到端快 4.2×）**；`10k × 2048-d` 全精度 `FloatVector(2048)` 写入 **`693.5 rows/s`**（端到端 `40.19s`），较 pgvector `halfvec(2048)`（`66.2 rows/s / 151.07s`）**快 10.5×（端到端快 3.8×）**；`50k × 1024-d`（4 写手）达 **`1,073 ~ 2,259 rows/s`**（端到端 `74.6 ~ 78.2s`）。
   - **过滤近邻检索延迟与并发吞吐（Round 2 生产默认 `Bounded` + `ef≥256`）**：
     - **知识库 `10k × 1024-d`**（5 库过滤）：`C=1` `p50=6.21ms / p95=7.58ms`（`161.0 QPS`，快于 pgvector **4.7×**）；`C=8` `p50=8.74ms`（**`703.3 QPS`**，快于 pgvector **5.9×**）；`C=32` **`313.2 QPS`**（快 **4.4×**）。
     - **知识库 `10k × 2048-d`**（全精度 `FloatVector` vs PG `halfvec`）：`C=1` `p50=9.79ms`（快 **3.2×**）；`C=8` **`550.4 QPS`**（快 **5.2×**）；`C=32` **`245.4 QPS`**（快 **3.6×**）。
     - **知识库 `50k × 1024-d`**（10 库过滤）：`C=1` `p50=8.63ms / p95=14.13ms`（`97.6 QPS`）；`C=8` `p50=12.84ms`（**`464.9 QPS`**）；`C=32` **`233.5 QPS`**，`Recall@10 = 1.000`。
     - **平台点位 `10k × 1024-d`（IP + `source_id` 过滤）**：`C=1` `p50=4.56ms / p95=5.67ms`（`216.7 QPS`，快于 PG 向量点积全扫 **7.0×**）；`C=8` **`657.3 QPS`**（快 **4.6×**）；`C=32` **`292.4 QPS`**（快 **3.1×**）。
     - **助手长期记忆 `2,000` 热用户行（4k 总量）**：`C=1` `p50=6.28ms`（`153.1 QPS`，快于 PG `bytea` 应用层扫描 `170.2ms` **27.1×**）；`C=8` `p50=9.79ms`（**`641.7 QPS`**，快于 PG `bytea` `1,367.6ms` **140×**）。
   - **混合压测稳定性与故障自愈**：24 并发读 + 2 并发写持续 60s 压测 **0.00% 错误率**（Round 1 `Bounded ef=160` 达 `224.8 QPS / 309.9 write r/s`；Round 2 `Bounded ef=256` 触发后台 compaction 与增量 HNSW 重建期间仍保持 `77.5 ~ 206.0 QPS / 176.5 write r/s` 与 **0.00% 错误**）。运行中强制执行 `docker restart milvus-dt-bench`，长连接客户端 `+0.35s` 感知断连、`+5.11s` `ping()` 恢复、**`+6.55s`** 长连接与全新客户端均验证 `count == 500`（零数据丢失）且 Top-1 精确命中。

---

## 2. 隔离测试环境与同口径对照规范

### 2.1 容器配额与隔离边界

所有验证与压测均在独立匿名容器与回环高位端口运行，**全程未触碰宿主机运行中的 `timescaledb:5432`、`redis:6379`、`minio:9000`、`gitea:3000` 及 `digitaltwin-local-*`**，并在每轮验证结束后执行 `docker rm -fv` 彻底清理。

| 角色 | 容器名 | 镜像与精确 Digest | 架构 | 绑定端口 | 硬配额 | 关键运行参数 |
|---|---|---|---|---|---|---|
| **pgvector 对照库** | `pgvector-dt-bench` | `timescale/timescaledb:2.31.0-pg18`<br>(`sha256:0fcff5761363809d...`)<br>PostgreSQL 18.6 + pgvector `0.8.1` + `pg_trgm 1.6` | `linux/arm64`（原生） | `127.0.0.1:25432` | **`4 vCPU / 4 GiB`** | `shared_buffers=1GB`, `work_mem=32MB`, `maintenance_work_mem=512MB`, `effective_cache_size=3GB`, `max_connections=200`, `TZ=UTC`；使用项目真实 `tier_bootstrap._vector_ddl` 建表与 HNSW 索引 |
| **Milvus 被测库** | `milvus-dt-bench` | `milvusdb/milvus:v2.5.27`<br>(`sha256:ea3b924dfb2129fa...`)<br>Standalone（嵌入式 etcd + local storage） | `linux/arm64`（原生） | `127.0.0.1:29530` / `29091` | **`4 vCPU / 4 GiB`** | `ETCD_USE_EMBED=true`, `COMMON_STORAGETYPE=local`, 只读挂载 `docker/milvus/embedEtcd.yaml`, `seccomp:unconfined`, `TZ=UTC`; 启动至 `/healthz` 返回 `200 OK` 仅需 `4 ~ 5s` |

> 宿主机环境：macOS Apple Silicon（Docker Desktop 16 vCPU / 31.3 GiB RAM, `aarch64`），Python `3.12.13` + `httpx 0.28.1` + `asyncpg 0.31.0` + `numpy 2.5.2`。两套镜像均为原生 `linux/arm64`，零跨架构转译损耗。

### 2.2 同口径度量与召回真值规则

1. **双分布确定性向量语料（`seed=20261223`）**：
   - **真实聚类语料（主基准）**：`40 ~ 200` 主题簇 + 维数归一化高斯扰动（`rel_noise = 0.65 / sqrt(dim)`，查询扰动 `0.45 / sqrt(dim)`），单位 L2 归一化，同簇 Top-10 余弦相似度位于 **`0.63 ~ 0.92`**，真实模拟 BGE/OpenAI/Qwen 语义分布并覆盖平台 `IP >= 0.58` 阈值。
   - **极端各向同性对抗语料（压力基准）**：高维准正交单位球分布，用于压力测试 HNSW 图遍历与 `ef` 敏感度上限。
2. **精确真值 `Recall@10`**：所有 `Recall@10` 均以 `numpy` FP32 过滤后全量暴力矩阵乘积 Top-10 作为精确真值（每组 50 ~ 100 条独立查询均值）。
3. **写路径同口径**：pgvector 沿用生产既有结构（写入带现存 HNSW 索引的 `kb_chunk_embeddings` / `kb_chunk_embeddings_2048`、`double precision[]` 的 `collect_point_embeddings`、`bytea` 的 `assistant.knowledge_chunks`）；Milvus 经项目真实 `AsyncMilvusClient.upsert()`（500 行/批），并单独记录 `flush` + HNSW `M=16, efConstruction=200` 建索引耗时与端到端总耗时。
4. **存储与内存净口径**：Round 2 在全新无历史残留的 `milvus-dt-bench` 上装载 34,000 条向量（`10k×1024 + 10k×2048 + 10k×1024 + 4k×1024`）后，对比 PG `CHECKPOINT` 后的 `pg_total_relation_size` 与 Milvus `/var/lib/milvus` 分目录 `du -sb`（明确区分 `data/insert_log`、`data/index_files`、`rdb_data` RocksMQ WAL 与 `etcd`）。

---

## 3. 跨引擎端到端语义等价性核验（Parity：19/19 PASS）

在真实 PostgreSQL 18.6（关系表 + pgvector 0.8.1）与真实 Milvus 2.5.27 上，经项目真实业务类（`PgVectorIndex` vs `MilvusVectorIndex`、`ingest_vectors`、`reembedding`、`source_records`、`knowledge_base`、`PointIndexWorker`、`PointSearch`、`point_embedding_state`、`point_service`、`source_service`、`PgLongTermStore` vs `MilvusLongTermStore`）执行双写双读自动比对，全部 **19/19 项通过**：

| 编号 | 领域 | 核心断言与实测证据 | Round 1 | Round 2 |
|---|---|---|:-:|:-:|
| `KB-01` | 知识库 | 1024 维余弦 5 查询 × Top-10 排序 100% 一致，最大分差 **`4.11e-8`**（≤ `1e-4`） | PASS | **PASS** |
| `KB-FRESH` | 知识库 | 全新 `AsyncMilvusClient`（模拟独立 `ROLE=api` 进程）直查既有集合命中 Top-1 | **FAIL**（P0） | **PASS** |
| `KB-02` | 知识库 | 2048 维（PG `halfvec(2048)` vs Milvus `FloatVector(2048)`）Top-1 精确一致、Top-10 重合 **`10/10`**，fp16/fp32 最大分差 `1.29e-5` | PASS | **PASS** |
| `KB-03` | 知识库 | 动态维度 `384 / 1536 / 3072` 在 Milvus 全通过；pgvector 正确拒绝 `3072` 维（`VectorDimensionMismatch`） | PASS | **PASS** |
| `KB-04` | 知识库 | 2 批 `stage` → `write_staged_vectors(12)` → `has_current`/`has_legacy`/`unverified` → `discard`（两库暂存均归 `0`） | PASS | **PASS** |
| `KB-05` | 知识库 | 55 条与查询完全重合的历史修订分块触发 2 趟过采样过滤，3/3 当前分块与 PG 排序精确一致 | PASS | **PASS** |
| `KB-06` | 知识库 | 整库重嵌 `remaining(10+5)` → `put_vectors` → `count_vectors(15)` → `1024→2048` 切代检索 → `sweep` 清理旧代次（`15→0`） | PASS | **PASS** |
| `KB-07` | 知识库 | 关系事务回滚不触发 `after_commit`（4/4 线上向量完好）；提交后分块（`4→3`）、文档（`3→2`）、整库（`2→0`）逐级清零 | PASS | **PASS** |
| `PT-01` | 平台点位 | 精确编码 / 纯语义（`IP≥0.58`）/ 词法 / 混合 4 组查询排序与 RRF 分数完全一致（偏差 **`< 1e-9`**） | PASS | **PASS** |
| `PT-FRESH` | 平台点位 | 全新 `AsyncMilvusClient` 执行 `PointSearch.search()` 返回 `mode="hybrid"` 与精确命中（不再静默降级） | **FAIL**（P0） | **PASS** |
| `PT-02` | 平台点位 | `source_id` 作用域过滤（跨源隔离 + 空数据源）与 PG 完全等价 | PASS | **PASS** |
| `PT-03` | 平台点位 | 修改点位描述导致 `content_hash` 过期时两引擎均拒召回，单次重嵌后双双恢复 | PASS | **PASS** |
| `PT-04` | 平台点位 | 失败点位 60 秒冷却抑制重嵌 + `:rebuild mode="retry_failed"` 解除冷却并补齐 `5/5` | PASS | **PASS** |
| `PT-05` | 平台点位 | 重建代次 `0→1` 与维度切换 `1024→1536`，旧维度集合自动清零（`0`）、新维度集合 `5` 条且检索等价 | PASS | **PASS** |
| `PT-06` | 平台点位 | 单点删（`5→4`）、删数据源（`4→2`）、批量删（`2→0`）元数据与向量集合均彻底清零 | PASS | **PASS** |
| `AM-01` | 助手记忆 | `remember` + `search_report` Top-K 标题与排序一致（分差 **`1.20e-8`**），严格隔离 `(scope, owner_id, embedding_space_id)` | PASS | **PASS** |
| `AM-FRESH` | 助手记忆 | 全新 `AsyncMilvusClient` 执行 `MilvusLongTermStore.search_report()` 命中 3 条且 `is_complete=True` | **FAIL**（P0） | **PASS** |
| `AM-02` | 助手记忆 | 25 条历史 `bytea` 记忆：首查零模型调用（`embed_calls=[1]`）迁移 20 条并返回 `is_complete=False`；二查迁移余下 5 条并返回 `is_complete=True` | PASS | **PASS** |
| `AM-03` | 助手记忆 | Milvus 不可达时 `remember` fail-open 保留关系正文（`is_searchable=False`），`search_report` 平滑降级提示无未捕获异常 | PASS | **PASS** |

---

## 4. Round 1 检出缺陷与瓶颈 → Round 2 修复复验总览

| 级别 | Round 1 实测现象与根因 | 落地修复与调优措施 | Round 1 → Round 2 量化成效 |
|---|---|---|---|
| **P0（阻断）** | 真实 Milvus 2.5.27 `/v2/vectordb/entities/search` 返回实际主键字段名（如 `chunk_id`/`point_id`）而非 `"id"`；`AsyncMilvusClient.search()` 未在缓存缺失时惰性解析主键，导致**所有全新 `ROLE=api` 进程首次检索 100% 报错**（`deploy` 实连测试与 3 项 `*-FRESH` 用例全败；单元测试假件硬编码 `"id"` 掩盖了此问题） | `AsyncMilvusClient.search()` 在响应缺少 `"id"` 且 `_pk_fields` 未命中时自动调用一次 `describe_collection` 并缓存主键；同步修正全部 4 份内存假件并在 3 个服务实连 E2E 中新增全新读客户端断言 | `deploy` 实连：**5/6 → 6/6 PASS**<br>Parity：**16/19 → 19/19 PASS**<br>重启后新客户端直查：**PASS** |
| **P1（性能）** | `AsyncMilvusClient` 硬编码默认 `search_consistency_level="Strong"`，Milvus 2.5 每次检索等待 RootCoord TSO + timetick 屏障产生 **`~398 ms`** 延迟地板，单并发吞吐仅 `2.7 ~ 3.1 QPS`（比 pgvector 慢 11.8×，比助手 Python `bytea` 还慢 2.3×） | `VectorDbSettings` 新增 `vector_search_consistency: MilvusConsistencyLevel = "Bounded"`（可经 `VECTOR_SEARCH_CONSISTENCY` / `ASSISTANT_VECTOR_SEARCH_CONSISTENCY` 覆盖）并装配到 3 个服务容器；全部 `query`/`get`/`count` 及助手补算后回查继续强制 `"Strong"` | `KB 10k×1024 C=1 p50`：**`397.7ms → 6.21ms`（64× 提速）**<br>`KB 10k×1024 C=8 QPS`：**`20.0 → 703.3`（35.2× 提升）**<br>`Assistant 2k C=1 p50`：**`398.8ms → 6.28ms`（63.5× 提速）** |
| **P1（召回）** | HNSW 检索下限 `_EF_MIN = 64` 使知识库 `limit=10` 实际 `ef=160`，在极端各向同性 10%~20% 选择率语料上 `Recall@10` 跌至 `0.873 ~ 0.915`（低于 `0.95` 红线） | 知识库、平台点位、助手统一将 HNSW 检索下限提升至 **`_EF_MIN = 256`**（`ef = max(256, limit * 4)`） | 真实聚类全场景：**`Recall@10 = 1.000`**<br>极端各向同性 10k/50k：**`0.915/0.873 → 0.972/0.951`**（延迟仅 `+0.7 ms`） |
| **P2（协议）** | `build_create_collection_payload` 拼写为 `"enabledDynamicField"`，导致 `is_dynamic_field_enabled=True` 被 Milvus 2.5.27 静默忽略 | 修正为 Milvus REST v2 规范键名 `"enableDynamicField"` | 真库探针实测 `describe_collection` 返回 **`enableDynamicField=True`** |

---

## 5. 同配额全量性能、召回与压测对照

### 5.1 批量向量写入吞吐与 HNSW 建索引耗时（`4 vCPU / 4 GiB`，`batch=500`）

| 场景 | 引擎与配置口径 | 写入耗时 (s) | 写入吞吐 (rows/s) | 批次 p50 / p95 (ms) | Flush + HNSW 建索引 (s) | 端到端总耗时 (s) | Milvus 相对 pgvector 加速 |
|---|---|---:|---:|---:|---:|---:|---:|
| **`10k × 1024-d`**（R1 无争抢基线） | pgvector（带活 HNSW `ef_c=64`） | 86.33 | 115.8 | 4,530.8 / 4,719.7 | *（在线逐行建图）* | 86.33 | — |
| **`10k × 1024-d`**（R1 无争抢基线） | **Milvus 2.5.27**（`ef_c=200`） | **7.36** | **1,358.1** | **368.6 / 380.7** | 13.16 | **20.53** | **写入 11.7× / 端到端 4.2×** |
| **`10k × 2048-d`**（R1 无争抢基线） | pgvector `halfvec(2048)`（`ef_c=64`） | 151.07 | 66.2 | 7,859.5 / 8,405.4 | *（在线逐行建图）* | 151.07 | — |
| **`10k × 2048-d`**（R1 无争抢基线） | **Milvus `FloatVector(2048)`**（`ef_c=200`） | **14.42** | **693.5** | **718.2 / 754.1** | 25.77 | **40.19** | **写入 10.5× / 端到端 3.8×** |
| **`10k × 2048-d`**（R2 聚类语料） | pgvector `halfvec` vs **Milvus FP32** | 263.48 vs **22.43** | 38.0 vs **445.9** | 8,494.8 vs **1,049.8** | — vs 15.29 | 263.48 vs **37.72** | **写入 11.7× / 端到端 7.0×** |
| **`Platform 10k × 1024-d`**（R2） | PG 无向量索引表 vs **Milvus HNSW** | 2.17 vs 7.22 | 4,614.8 vs 1,385.5 | — | 无索引 vs 5.10 | 2.17 vs 12.31 | *(见注 1)* |
| **`50k × 1024-d`**（4 并发写手） | **Milvus 2.5.27**（R1 / R2） | **22.14** / 46.59 | **2,258.9** / 1,073.1 | **784.3** / 1,520.8 | 52.47 / 31.59 | **74.61** / 78.18 | 5 万向量 `< 80s` 就绪 |

> *注 1*：平台点位表 `platform.collect_point_embeddings` 在 PostgreSQL 中采用无 HNSW 索引的 `double precision[]` 列存储，因此纯插入快（`4,615 r/s`），但代价是查询时每次都需做点积全扫描（见 5.3 节，查询慢于 Milvus `4.6× ~ 7.0×`）。另外 Round 2 的 `[1A]` 阶段受宿主机短暂后台 IO 抖动影响（PG `184.8s`、Milvus `94.3s`），相邻的 `[1B]`（2 倍维度）即恢复正常（`22.4s / 445.9 r/s`），因此上表同时列示 Round 1 无争抢基线与 Round 2 聚类语料实测。

---

### 5.2 过滤 HNSW 召回精度（`Recall@10` vs 精确 FP32 暴力真值）

#### A. 真实聚类语义语料（Top-10 余弦 `0.63 ~ 0.92`，Round 2 生产默认 `Bounded` + `ef≥256`）

| 工作负载与过滤条件 | 过滤选择率 | pgvector 默认 (`ef_search=40`) | pgvector 调高 (`ef_search=256`) | **Milvus 生产默认 (`Bounded`, `ef=256/320`)** | Milvus `Strong` (`ef=256`) |
|---|---:|---:|---:|---:|---:|
| 知识库 `10k × 1024-d`（`base_id` + `model`） | 20% | 0.849 | 1.000 | **1.000** | 1.000 |
| 知识库 `10k × 2048-d`（PG `halfvec` vs Milvus FP32） | 20% | 0.837 | 0.999 | **1.000** | 1.000 |
| 平台点位 `10k × 1024-d`（`model_sig` + `source_id`, IP, `ef=320`） | 10% | *(精确全扫 1.000)* | — | **1.000** | — |
| 助手长期记忆 `4k × 1024-d`（热用户 `2k` 行, `ef=256`） | 50% | *(Python 全扫 1.000)* | — | **1.000** | — |
| 知识库 `50k × 1024-d`（10 库过滤, `ef=256`） | 10% | — | — | **1.000** | — |

#### B. 极端各向同性高维对抗语料 `ef` 敏感度曲线（Round 1 诊断实测，过滤选择率 10% ~ 20%）

| 语料规模 | pgvector (`ef=40` / `ef=160`) | Milvus `ef=10` | Milvus `ef=64` | Milvus `ef=160` *(R1)* | **Milvus `ef=256` *(R2 生产默认)*** | Milvus `ef=512` |
|---|---:|---:|---:|---:|---:|---:|
| `10k × 1024-d`（20% 选择率） | 0.230 / 0.589 | 0.194 (`5.97ms`) | 0.668 (`6.47ms`) | 0.915 (`7.13ms`) | **0.972 (`7.85ms`)** | 0.997 (`7.93ms`) |
| `50k × 1024-d`（10% 选择率） | — | — | — | 0.873 | **0.951** | 0.986 |

> **关键发现**：在低选择率过滤检索下，Milvus 利用标量 `INVERTED` 索引生成位图预过滤再驱动 HNSW 搜索，因此无需 `iterative_scan` 即可在 `ef=256` 下实现 **真实语义语料 100.0% 召回** 与 **极端各向同性 5 万向量 ≥ 95.1% 召回**；而 pgvector HNSW 默认 `ef_search=40` 在过滤后丢弃 80% 候选，召回跌至 `0.837 ~ 0.849`（极端分布下仅 `0.230`）。

---

### 5.3 多并发过滤检索延迟与吞吐（`C=1 / C=8 / C=32`，Round 2 生产默认 `Bounded` + `ef≥256`）

| 场景与并发 | pgvector<br>`p50 / p95 (ms)` · `QPS` | Milvus `Strong` *(R1 默认)*<br>`p50 / p95 (ms)` · `QPS` | **Milvus `Bounded` *(R2 生产默认)***<br>**`p50 / p95 / p99 (ms)` · `QPS`** | **R2 默认 vs PG** | **R2 默认 vs R1 Strong** |
|---|---:|---:|---:|---:|---:|
| **KB `10k×1024` C=1** | 29.17 / 33.58 · 33.9 | 395.09 / 405.42 · 3.3 | **6.21 / 7.58 / 9.24 · 161.0** | **4.7× faster** | **63.6× faster** |
| **KB `10k×1024` C=8** | 78.92 / 145.38 · 119.5 | 398.12 / 415.98 · 20.0 | **8.74 / 19.71 / 20.56 · 703.3** | **5.9× QPS** | **35.2× QPS** |
| **KB `10k×1024` C=32** | 400.62 / 879.76 · 70.9 | 394.32 / 426.80 · 79.6 | **70.61 / 250.10 / 375.29 · 313.2** | **4.4× QPS** | **3.9× QPS** |
| **KB `10k×2048` C=1** | 31.47 / 35.52 · 31.3 *(fp16)* | 400.04 / 404.75 · 2.5 | **9.79 / 11.15 / 11.94 · 101.3** *(FP32)* | **3.2× faster** | **40.9× faster** |
| **KB `10k×2048` C=8** | 83.44 / 100.52 · 105.3 *(fp16)* | 394.33 / 417.71 · 20.0 | **11.81 / 22.79 / 28.38 · 550.4** *(FP32)* | **5.2× QPS** | **27.5× QPS** |
| **KB `10k×2048` C=32** | 404.60 / 895.41 · 68.8 *(fp16)* | 391.47 / 442.57 · 79.5 | **87.35 / 327.64 / 537.17 · 245.4** *(FP32)* | **3.6× QPS** | **3.1× QPS** |
| **KB `50k×1024` C=1** | — | 396.62 / 404.45 · 3.1 | **8.63 / 14.13 / 16.86 · 97.6** | — | **46.0× faster** |
| **KB `50k×1024` C=8** | — | 398.48 / 419.12 · 20.0 | **12.84 / 43.66 / 44.33 · 464.9** | — | **23.3× QPS** |
| **KB `50k×1024` C=32** | — | 395.19 / 437.43 · 79.8 | **92.07 / 336.48 / 523.55 · 233.5** | — | **2.9× QPS** |
| **Platform `10k×1024` C=1** | 32.16 / 33.94 · 30.9 | 395.16 / 402.74 · 3.3 | **4.56 / 5.67 / 6.12 · 216.7** | **7.0× faster** | **86.6× faster** |
| **Platform `10k×1024` C=8** | 42.61 / 81.97 · 144.2 | 397.63 / 413.96 · 20.0 | **9.64 / 20.76 / 23.00 · 657.3** | **4.6× QPS** | **32.9× QPS** |
| **Platform `10k×1024` C=32** | 304.35 / 596.90 · 95.8 | 393.08 / 429.07 · 79.8 | **75.92 / 284.53 / 396.61 · 292.4** | **3.1× QPS** | **3.7× QPS** |
| **Assistant `2k-hot` C=1** | 170.23 / 394.10 · 4.7 *(bytea)* | 397.39 / 405.08 · 3.1 | **6.28 / 7.93 / 9.41 · 153.1** | **27.1× faster** | **63.3× faster** |
| **Assistant `2k-hot` C=8** | 1,367.56 / 2,702.36 · 4.7 *(bytea)* | 395.84 / 422.98 · 20.0 | **9.79 / 24.14 / 28.63 · 641.7** | **139.7× faster** | **32.1× QPS** |
| **Assistant `2k-hot` C=32** | *(C=8 已过载 >1.3s)* | 384.20 / 429.46 · 79.6 | **145.53 / 528.36 / 790.22 · 160.0** | — | **2.0× QPS** |

---

### 5.4 高并发混合读写持续压测（50k 语料，24 读协程 + 2 写协程）

| 压测轮次与配置 | 时长 | 总读次数 / 读 QPS | 读 p50 / p95 (ms) | 持续写吞吐 / 删除量 | **错误率** | 容器峰值内存 |
|---|---:|---:|---:|---:|---:|---:|
| R1 `Strong`（`ef=160`） | 30s | 1,534 / 49.2 QPS | 403.3 / 1,232.1 | 352.9 r/s（写 11,000 / 删 10,700） | **0.00%** | 2,554.9 MiB |
| R1 `Bounded`（`ef=160`） | 60s | 14,143 / **224.8 QPS** | **41.5 / 311.8** | 309.9 r/s（写 19,500 / 删 19,200） | **0.00%** | 2,347.0 MiB（漂移 `+6.26%`） |
| R2 `Bounded`（`ef=256` 生产默认） | 60s | 4,675 / 77.5 QPS *(首片 206.0 QPS)* | 162.3 / 1,315.2 *(首片 62.4 / 378.5)* | 176.5 r/s（写 10,650 / 删 10,350） | **0.00%** | 2,191.4 MiB |

> **客观工程特征说明**：两轮混合压测在 24 并发读 + 持续高频增删（每 150ms 写 50 条并循环删 50 条）下均保持 **0.00% 错误率与零超时**。Round 2 从第 2 个 5s 切片起出现 `p95 ~ 1.3s` 抖动，原因在于高频 `upsert + delete` 使 growing segment 快速增长并在第 7~9 切片触发后台 `compaction` 与增量 HNSW 建图（容器 CPU 从 5% 升至 ~211%），而生产知识库与点位向量写入属低频增量更新，不会持续以 `>10,000 rows/min` 循环删写同一集合；即便在极端持续删写混流下仍能维持零错误运行。

---

### 5.5 故障注入与断连自愈验收（`docker restart milvus-dt-bench`）

在 500 条向量落盘并验证 `count == 500` 后，于运行中强制执行 `docker restart milvus-dt-bench`，在同一长连接 `AsyncMilvusClient` 实例上以 `250ms` 周期轮询 `ping()`，并于恢复后同时使用**原长连接客户端**与**全新创建的独立客户端**复核检索与计数：

| 验收指标 | Round 1 实测 | **Round 2 实测** | 判定 |
|---|---:|---:|:-:|
| 重启前 `ping()` / `count` | `True` / `500` | `True` / `500` | **PASS** |
| `ping()` 检测断连（`True → False`） | `+0.320s` | **`+0.348s`** | **PASS** |
| `ping()` 恢复连通（`False → True`） | `+5.598s` | **`+5.107s`** | **PASS** |
| 数据重加载 + 检索就绪时间 | `+6.400s` | **`+6.552s`** | **PASS** |
| 重启后实体计数（零数据丢失） | `500`（`0` 丢失） | **`500`（`0` 丢失）** | **PASS** |
| 原长连接客户端自动复用无残留坏连接 + Top-1 命中 | `True` | **`True`** | **PASS** |
| 重启后全新客户端（无缓存 `_pk_fields`）直查 Top-1 命中 | *(R1 存在 P0 缺陷)* | **`True`** | **PASS** |

---

### 5.6 内存与磁盘占用对照（纯净容器，同装 34,000 条向量）

装入完全相同的 34,000 条向量（`10k×1024-d` + `10k×2048-d` + `10k×1024-d` 平台点位 + `4k×1024-d` 助手记忆，原始 FP32 净浮点体量 `176.0 MiB`）后的精确资源占用如下：

| 维度 | pgvector 0.8.1（PG 18.6） | Milvus 2.5.27 Standalone（embedEtcd + local） | 工程解读与容量规划建议 |
|---|---:|---:|---|
| 空载常驻内存 | `118.9 MiB` | `209.6 MiB` | Milvus Standalone 常驻 Go/C++ 运行时与嵌入式 etcd 基线约 210 MiB |
| **34k 向量加载后内存** | **`630.3 MiB`** | **`1,150.0 MiB`（`1.12 GiB`）** | Milvus 将 4 套集合（含全精度 FP32 2048 维及平台/助手 HNSW 图与 INVERTED 索引）全量常驻内存；PG 2048 维用 `halfvec`（fp16）且平台/助手无 HNSW 索引 |
| **磁盘数据与索引占用** | **`367.82 MiB`**<br>（`kb_1024`: 132.49、`kb_2048`: 132.51、<br>`platform`: 80.55、`assistant`: 22.27） | **`1,017.23 MiB`**（`/var/lib/milvus/data`）<br>• `insert_log`: `676.87 MiB`<br>• `index_files`: `338.17 MiB`<br>• `delta_log` + `stats_log`: `1.71 MiB` | Milvus 落盘包含未压缩 binlog + HNSW 索引文件；另含 RocksMQ WAL `rdb_data`（`178.61 MiB`）与 `etcd`（`122.40 MiB`），总计 `1,320.38 MiB` |
| 运维容量提示 | 索引与表共享 PG 缓冲池与磁盘 | 默认 `gc.dropTolerance=24h`，删表空间次日自动回收 | 生产 Standalone 建议按「原始 FP32 向量体积 × `2.5 ~ 3.0`」规划内存配额（≥ 4 GiB 起步），磁盘预留 ≥ 5× 空间容纳 binlog + 索引 + RocksMQ WAL |

---

## 6. 自动化实库集成、单元测试与配置核验汇总

| 测试 / 校验套件 | 执行口径 | 结果 | 覆盖率 / 关键断言 |
|---|---|---|---:|
| `deploy` Live Milvus 2.5.27 | `MILVUS_REQUIRE_LIVE=1 MILVUS_TEST_PORT=29530 PYTHONPATH=server uv run --project server pytest server/deploy/tests/test_milvus_bootstrap.py -vv -W error` | **6 passed** (4.22s, 0 warning) | 真库建库、5 集合建表、HNSW/FLAT/INVERTED 索引、幂等双跑、全新客户端写入与检索闭环 |
| `platform-server` Live Milvus 2.5.27 | `MILVUS_REQUIRE_LIVE=1 MILVUS_TEST_PORT=29530 uv run --project server --package platform-server pytest server/services/platform-server/tests/integration/test_milvus_point_vector_e2e.py -vv -W error` | **1 passed** (16.77s, 0 warning) | 初始索引、独立全新读客户端混合检索、60s 冷却与失败重试、4→8 维切换清旧、点位/数据源级联清理 |
| `ai-server/knowledge` Live Milvus 2.5.27 | `MILVUS_REQUIRE_LIVE=1 MILVUS_TEST_PORT=29530 uv run --project server --package ai-server pytest server/services/ai-server/knowledge/tests/integration/test_milvus_knowledge_e2e.py -vv -W error` | **1 passed** (13.59s, 0 warning) | 摄取暂存/发布/丢弃、全新读客户端检索、屏蔽历史修订、跨维度整库重嵌切代、提交后级联清理 |
| `ai-server/assistant` Live Milvus 2.5.27 | `MILVUS_REQUIRE_LIVE=1 MILVUS_TEST_PORT=29530 uv run --project server --package ai-server pytest server/services/ai-server/assistant/tests/integration/test_milvus_longterm_memory_e2e.py -vv -W error` | **1 passed** (5.32s, 0 warning) | 多用户隔离、全新读客户端检索、历史 `bytea` 零模型迁移、跨维度模型切换重算 |
| `server/lib` Milvus 单元测试 | `uv run --project server --package lib pytest server/lib/tests/unit/test_milvus_*.py server/lib/tests/unit/test_tri_db_config_and_spi.py -q --cov=lib.db.vector --cov-branch` | **38 passed** | `milvus.py` **100%**, `milvus_client.py` **100%**, `milvus_protocol.py` **100%**, `milvus_transport.py` **100%**, `registry.py` **100%**（行+分支双 100%） |
| 服务层 Milvus 专项单元测试 | `platform-server`（10 passed）+ `ai-server/knowledge`（8 passed）+ `ai-server/assistant`（6 passed） | **24 passed** | 全部 CRUD、wiring、降级与配置校验全绿 |
| P2 真库协议回归探针 | 真实 Milvus 2.5.27 创建 `is_dynamic_field_enabled=True` 集合并调用 `describe_collection` | **PASS** | `enableDynamicField == True` |
| 编排与环境模板校验 | `docker compose -f docker/compose.milvus.yml config --quiet` & `diff -u .env.example .env.template` | **PASS** | 编排语法合法，`.env.example` 与 `.env.template` 逐字节一致 |
| 临时容器清理复核 | `docker rm -fv milvus-dt-bench pgvector-dt-bench` + `docker ps -a` | **PASS** | 零残留压测容器，宿主机既有容器全部 `healthy` 未受影响 |
