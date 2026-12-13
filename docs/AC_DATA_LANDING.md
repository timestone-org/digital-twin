# 空调数据面上线核对

适用于平台直读 EMS 的原始分钟数据、数据绑定和季节达标配置。整栈安装与更新按 [Docker 部署指南](../docker/README.md) 或 [Windows 部署手册](DEPLOY_WINDOWS_NSSM.md) 执行。现场视图形状见 [SQL 视图说明](../scripts/sql/hvac-source-views/README.md)。

## 部署前

1. 核实目标环境、只读账号、允许读取的对象、现场时区与字符集。平台进程读取 `PLATFORM_SQLSERVER_*` 和 `PLATFORM_ACSOURCE_TIMEZONE`，Compose 的变量映射见[编排文件](../docker/compose.yml)。API 与 worker 使用一致的来源设置。
2. 检查平台数据库迁移与认证种子结果。Docker 的 `database-migrate` 负责调度，现场 EMS 库不在迁移范围内。
3. 经网关检查 `ac:view` 和 `ac:manage` 两类账号。查看数据只需查看权限，发现可绑定的外库对象和修改配置都需管理权限。

## 验收

在[平台契约](../server/services/platform-server/openapi.json)中查询以下路径，统一前缀为 `/api/v1/platform`。写入检查使用隔离的测试机组。

| 检查项 | 预期结果 |
|---|---|
| `GET /ac-datasets/{dataset}/source-objects` | 只列满足名称和列形状要求的对象。仅有查看权的账号不能浏览外库结构 |
| `GET /ac-units/{ac_unit_id}/data-bindings` | 读回的原始分钟数据绑定与目标机组一致 |
| `GET /ac-units/{ac_unit_id}/raw-samples` | 用已知当地时刻核对 UTC 时间，检查连续两页的边界、空值与真实零值 |
| `GET /ac-units/{ac_unit_id}/raw-series` | 对同一时间窗核对分桶结果与原始读数 |
| `PUT /ac-units/{ac_unit_id}/compliance-policies` | 保存完整两季配置后用 GET 回读，核对生效季节、时区、跨年边界和空值含义 |
| 在隔离环境模拟 EMS 不可用 | 依赖 EMS 的读取明确报告不可用，平台就绪和本地空间配置仍可用 |

## 升级与回退

回退应用时保留已扩展的数据库结构。启用冬季配置后，旧的单季写入入口会拒绝覆盖，保留能读写完整策略的客户端和平台版本。抽取规则或房间配置发生变化后，检查批次是否仍有效，再按需重算并核对训练版本。

[数据契约](AC_DATA_DESIGN.md) · [开机事件](AC_STARTUP_DESIGN.md) · [房间工作流](AC_MODEL_DESIGN.md) · [发布与每日增量](AC_PUBLISH_DESIGN.md)
