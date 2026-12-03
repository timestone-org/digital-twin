# Codex 项目配置

在 Codex 中打开本仓库并启动新任务。根目录 [AGENTS.md](../AGENTS.md) 是项目指令入口，
按任务范围指向工程规范、领域上下文与架构决策。

## 权限与模型

项目沿用 Codex 客户端和用户的模型与权限设置。需要按仓库配置时，使用受信任项目的
`.codex/config.toml`。用户级配置位于 `~/.codex/config.toml`。

## 日常使用

1. 在仓库目录启动新任务，确认已加载根目录 `AGENTS.md`。
2. 编辑前按任务范围完成[上下文预检](agents/domain.md#上下文预检)。
3. 修改项目指令时更新 `AGENTS.md`，详细工程规范维护在 [`docs/agents/`](agents/)。

## 官方文档

- [AGENTS.md 的发现与加载规则](https://learn.chatgpt.com/docs/agent-configuration/agents-md)
- [Codex 配置层级与权限设置](https://learn.chatgpt.com/docs/config-file/config-basic)
