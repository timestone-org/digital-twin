---
status: accepted
date: 2026-08-10
---

# ADR-0003：一库多 schema，写独占、读放行

后端共享一个 PostgreSQL database。每个 schema 由一个数据属主独占写入和迁移。跨 schema 只允许通过独立只读权限读取，禁止跨 schema JOIN、外键和事务，各属主独立维护 ORM 模型。AI 服务同一代码单元内保留两个既有属主与迁移链，见 [ADR-0066](0066-助手与知识库由同一AI服务承载.md)。

这在保留写隔离、迁移归属和未来分库能力的同时，避免大批量只读数据被迫绕经 HTTP。schema 与服务清单由 [微服务架构](../ARCHITECTURE_MICROSERVICES.md) 维护，ADR 不再复制易过时的库存表。


## 部署核对

独立只读权限是隔离要求。当前[默认编排](../../docker/compose.yml)与[无 AI 编排](../../docker/compose.without_ai.yml)将同一 `POSTGRES_USER` 传给多个应用。平台的[归档与订阅连接池](../../server/services/platform-server/src/platform_server/container.py)复用业务 DSN，读取[点位历史](../../server/services/platform-server/src/platform_server/apps/collect/services/history_source.py)与[订阅](../../server/services/platform-server/src/platform_server/apps/dashboard/services/viewers.py)时设置 `SET TRANSACTION READ ONLY`。

连接池隔离和事务只读限制了这些查询路径。数据库角色层的写权限是否按属主隔离，还需核对实际账号、角色与授权。仅分离迁移账号不能证明各服务已获得独立的跨 schema 只读权限。

模型目录沿用历史物理表作为兼容例外。`platform.llm_providers`、`platform.llm_assignments` 和 `platform.llm_provider_credentials` 的唯一业务写者是 AI 服务。表级授权及切换见 ADR-0066，部署迁移仍按既有链执行。
