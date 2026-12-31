# AI 服务

`ai-server` 由同一镜像承载模型管理、点位嵌入、助手与工作流、知识库 API、语音及后台摄取。两个公开前缀各有独立的 OpenAPI 契约与迁移链。运行配置与发布方式见 [微服务架构](../../../docs/ARCHITECTURE_MICROSERVICES.md) 和 [Docker 部署](../../../docker/README.md)。

| 模块 | 契约与迁移 | 环境变量 |
| --- | --- | --- |
| 助手 | [`assistant/`](assistant/) | `ASSISTANT_*` |
| 知识库 | [`knowledge/`](knowledge/) | `KNOWLEDGE_*` |
| 模型目录 | [模型管理](src/ai_server/apps/llm_providers/)及[点位向量](src/ai_server/apps/point_embeddings/) | `AI_LLM_*`、`AI_CATALOG_REDIS_DB` |
| 进程与启用模块 | [`src/ai_server/`](src/ai_server/) | `AI_*` |

先由部署迁移作业建立平台目录表，升级已有部署要保留原密钥。在 `server/services/ai-server` 工作目录准备 `.env`，包含 [`AI_*` 示例](.env.example) 和已启用模块的配置。助手从同一进程读取知识库时，将 `ASSISTANT_KNOWLEDGE_BASE_URL` 指向该进程的 HTTP 地址。

```bash
uv run --project ../.. --package ai-server alembic -c assistant/alembic.ini upgrade head
uv run --project ../.. --package ai-server alembic -c knowledge/alembic.ini upgrade head
uv run --project ../.. --package ai-server ai-server
```

只启用一个模块时运行对应的迁移链。另开进程启动知识库 worker：

```bash
AI_APP_ROLE=worker uv run --project ../.. --package ai-server ai-server
```

## 验证

从仓库根执行 `bash scripts/ai-harness.sh`。需要 Docker、uv 和已安装前端依赖的 pnpm 工作区。
脚本在临时 PostgreSQL、Redis 和独立工作目录运行，默认使用测试替身代替付费模型。
报告目录由脚本输出。能力范围、真实供应商复核和回滚顺序见[整合与验收](../../../docs/AI_SERVICE_CONSOLIDATION_PLAN.md)。

模型管理的公开地址保持 `/api/v1/platform/llm-*`。修改路由后，在当前目录执行
`uv run --project ../.. --package ai-server python assistant/scripts/export_management.py`，
并在平台目录导出公开 OpenAPI。两份快照都由契约用例核对。API 进程内部按相同连接参数
复用目录与令牌客户端。worker 使用 `KNOWLEDGE_LLM_BASE_URL` 访问内部 API。
