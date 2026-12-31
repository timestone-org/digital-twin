# platform-server

业务平台按[功能目录](src/platform_server/apps/)组织，包括空调与空间、采集配置、大屏与素材、台账与公式、报告、分析建模、模型供应商、运行参数和平台 MCP。采集**运行时**在 `collector-server`，切线见
[ADR-0001](../../../docs/adr/0001-采集运行时独立成服务而配置面留在平台.md)。

| 项 | 取值 |
|---|---|
| 对外前缀 | `/api/v1/platform` |
| 端口 | 8005 |
| 数据 schema | `platform`（写独占，见 [ADR-0003](../../../docs/adr/0003-一库多schema且写独占读放行.md)） |
| 外部依赖 | 现场 EMS 的 SQL Server，**只读**（见 [ADR-0009](../../../docs/adr/0009-空调原始数据由平台直读外部EMS库.md)）；`collect` schema 的归档宽表与 Redis 快照，**跨服务只读**；`realtime` schema 的订阅表，**跨 schema 只读**；Redis 命令总线（发起端）；realtime-hub 的内部推送端点 |
| 内部面 | 采集计划 `/internal/v1/platform/collect-plan`、模型目录与订阅凭据等，服务级密钥 `X-Service-Key`，边缘对 `/internal/` 一律 deny |
| 运行角色 | `api`（HTTP）、`worker`（队列消费）、`publisher`（大屏与采集页面实时发布，**全局单活、无端口无探针**），见 [ADR-0002](../../../docs/adr/0002-重任务用运行角色而非独立服务.md) |

边界、通用语言与不变量见 [`CONTEXT.md`](CONTEXT.md)。

## 本地跑

```bash
# 在本服务目录配置独立开发环境，保留已有 .env
test -f .env || cp .env.example .env
# 按模板填写数据库、EMS、Redis、对象存储和密钥
uv sync --package platform-server
uv run alembic upgrade head
uv run platform-server                          # api 角色
# 以下角色各在独立终端运行。worker 会执行队列和已启用的定时任务。
PLATFORM_APP_ROLE=worker uv run platform-server
PLATFORM_APP_ROLE=publisher uv run platform-server
```

受保护的业务请求通过网关访问，平台验证边缘签名。公开大屏按票据访问，健康探针和内部接口有各自的访问规则。整栈启动、迁移和种子见[部署指南](../../../docker/README.md)。本地调试使用隔离的数据库、Redis 和对象存储，避免消费其他环境的任务。

## 命令

```bash
uv run pytest                                  # 四层测试
# ⚠ 用 `python -m`：每个服务都有一个同名的顶层 `scripts` 包，装进同一个
# workspace venv 会互相遮蔽，故由 CWD 决定用哪份，不另立可执行名
uv run python -m scripts.export_openapi         # 重新导出 openapi.json
uv run python -m scripts.export_openapi --check # 与代码比对（CI 用）
uv run alembic current                         # 查看当前迁移版本
```
