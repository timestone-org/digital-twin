# AI 助手

对话式助手。按用户当前所在的**工作面**装配技能，编排模型与工具，
把每一步如实推给前端。

## 运行

按[统一入口](../README.md)装配。由 `AI_APP_ROLE` 决定运行角色，默认 HTTP 端口为 8009。
模块保留独立的迁移链和 OpenAPI，部署时使用同一份 AI 镜像。

配置见 `.env.example`。⚠ `ASSISTANT_MODEL_ENABLED=true` 时必须同时配
`ASSISTANT_MODEL_API_KEY`，否则**启动即失败**——这是刻意的，见 CONTEXT.md §3。

技能采用标准 `SKILL.md` 目录。复制技能、配置多页面路径映射及工具扩展方式见
[技能与上下文工程](../../../../docs/AI_ASSISTANT_SKILLS.md)。

## 它不做什么

- 不直连别的服务的 schema。业务配置和知识检索分别通过平台与知识库的授权 HTTP 接口读取。
- 改画布的工具在浏览器执行。草稿默认由用户保存。用户明确要求保存，或实时绑定需要落库时，可按[保存边界](../../../../docs/adr/0023-助手改画布的工具在浏览器里执行.md)调用 `dashboard.save`。首次调用前须告知会保存整份草稿。
- 不在公开大屏上出现。那是全站唯一的匿名面，不给它接模型。

## 导出 openapi

```bash
# 在本目录运行
uv run --project ../../.. --package ai-server python scripts/export_openapi.py
uv run --project ../../.. --package ai-server python scripts/export_openapi.py --check
```
