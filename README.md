# DigitalTwin

[![main CI](https://github.com/timestone-org/digital-twin/actions/workflows/ci.yml/badge.svg?branch=main&event=push)](https://github.com/timestone-org/digital-twin/actions/workflows/ci.yml)

DigitalTwin 是一个自托管的工业数字孪生平台。从现场设备采集数据，在浏览器中组态大屏并查看 2D / 3D 孪生，再用同一批点位数据构建台账、报告和分析模型。

- **采集与实时监控**。支持 OPC UA、只读 Modbus TCP 和 HTTP 数据源，提供点位配置、实时订阅和历史归档。独立的 OPC UA 服务可为上位系统提供 `opc.tcp` 端点。
- **大屏与孪生**。在画布上组态仪表盘、编辑 2D 图元、配置 3D 模型和绑定点位。可启用独立的计量层级图工具。
- **台账、报告与建模**。配置指标和公式，生成报告，训练和发布分析模型。
- **AI 助手与知识库**。按工作面提供对话和编辑工具，支持文档摄取、混合检索及带原文引用的问答。相关能力按部署和模型配置启用。

## 快速开始

安装 Git、Docker 和 Docker Compose v2。`docker/compose.yml` 是默认的含 AI 编排，连接 PostgreSQL、Redis 和 S3 兼容对象存储。可使用现有存储，也可先启动[独立存储编排](docker/README.md#独立存储)。数据库需支持 TimescaleDB、pgvector 和 `pg_trgm`，迁移账号需能创建所需扩展。平台还要求配置现场 EMS 的只读连接参数。

```bash
git clone https://github.com/timestone-org/digital-twin.git
cd digital-twin/docker
cp ../.env.template .env
# 按模板填写服务地址、密钥和首次初始化的管理员密码。
docker compose config --quiet
docker compose up -d --build
docker compose ps -a
```

迁移与内置账号初始化由 `database-migrate` 执行，成功后后端才会启动。打开 [http://localhost:8080/ai/](http://localhost:8080/ai/)，使用配置中的种子管理员登录。页面端口由 `EDGE_HTTP_PORT` 控制。

如果只需要非 AI 功能，独立的无 AI 编排自带数据库、Redis 和 MinIO。它仍需要填写平台的 EMS 参数。

```bash
# 在 docker/ 目录执行。
cp without_ai.env.example .env.without_ai
# 按模板填写必填项。
docker compose --env-file .env.without_ai -f compose.without_ai.yml config --quiet
docker compose --env-file .env.without_ai -f compose.without_ai.yml up -d --build
```

对象存储、模型供应商、可选 MinerU 或层级图、Windows 部署及升级步骤见[部署指南](docker/README.md)和 [Windows 部署手册](docs/DEPLOY_WINDOWS_NSSM.md)。

## 架构与代码

前端采用 Vue 3、TypeScript 和 pnpm workspace，后端采用 Python、FastAPI 和 uv workspace。后端有 8 个服务代码单元。平台分 API、worker、publisher 三个角色，知识库分 API 和 worker 两个角色，连同边缘网关和可选层级图共 12 个应用部署单元。

| 路径                                                               | 内容                                                        |
| ------------------------------------------------------------------ | ----------------------------------------------------------- |
| [`web/`](web/)                                                     | Web 应用和 `@dt/*` 组件、画布、数据源及契约包               |
| [`server/services/`](server/services/)                             | 认证、平台、采集、OPC UA、实时通道、AI 助手、知识库和层级图 |
| [`server/domain/`](server/domain/) 与 [`server/lib/`](server/lib/) | 跨服务共享的领域机制与通用基础设施                          |
| [`server/deploy/`](server/deploy/) 与 [`docker/`](docker/)         | 迁移作业、镜像、边缘网关与部署编排                          |
| [`docs/`](docs/) 与 [`scripts/`](scripts/)                         | 架构决策、工程规范、检查与测试工具                          |
| [`examples/`](examples/) 与 [`postman/`](postman/)                 | 可导入示例、模拟服务和接口验证                              |

浏览器经边缘网关访问 `/ai/`、`/api/`、WebSocket 和 `/oss/`。OPC UA 的原生端口由服务独立提供。服务共用数据库，按 schema 划分数据所有权。详见[架构说明](docs/ARCHITECTURE_MICROSERVICES.md)、[上下文地图](CONTEXT-MAP.md)和 [API 契约](docs/agents/api-contract.md)。

## 本地开发与验证

开发环境使用 Python 3.12、uv、Node.js 24 和 pnpm 11.21.0。工具链以 [Python 版本文件](server/.python-version)、[前端 workspace](web/package.json)和 [CI 装配定义](.github/actions/)为准。

```bash
# 在仓库根目录执行。
uv sync --project server --all-packages --frozen
pnpm --dir web install --frozen-lockfile
pnpm --dir web dev
```

Vite 页面默认位于 [http://localhost:5173/ai/](http://localhost:5173/ai/)，API、WebSocket 和素材请求代理到本地边缘网关的 `8080` 端口。网关地址不同时，在启动 Vite 的环境中设置 `VITE_DEV_API_TARGET`。各服务的启动命令和配置示例见 [`server/services/`](server/services/)，前端环境变量见[前端文档](web/README.md)。

```bash
scripts/ci-local.sh --fast
# 针对前端改动运行相应测试，也可运行前端全量测试。
pnpm --dir web test
```

提交前运行快闸和修改范围内的定向测试。主流水线在推送 `main` 时自动运行，快闸通过后并行执行静态检查、测试分片、构建、契约和供应链检查，合并覆盖率后给出最终结果。PR 检查抽取逻辑版本一致性，慢闸门由每日流水线执行。参见 [CI 闸门地图](docs/agents/ci-gates.md)。

## 贡献与支持

- 使用 [GitHub Issues](https://github.com/timestone-org/digital-twin/issues) 搜索或报告问题。请附上提交或版本、运行环境、期望结果和脱敏复现材料。
- 提交 PR 和本地验证的流程见[贡献指南](CONTRIBUTING.md)，目录、类型、注释和测试要求见[工程规范](docs/agents/)。
- 项目由 [timestone-org](https://github.com/timestone-org) 维护。协作约定与私密报告入口见[社区行为准则](CODE_OF_CONDUCT.md)和[安全政策](SECURITY.md)。

## 许可

本仓库源码公开可见，尚未声明项目级开源许可证。第三方组件和素材各自适用其附带条款，参见[前端字体与授权说明](web/packages/tokens/src/fonts/README.md)和[依赖许可审核清单](scripts/gates/licenses-reviewed.json)。
