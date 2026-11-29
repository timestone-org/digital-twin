# 参与贡献

先搜索 GitHub Issues，确认问题是否已记录。新问题请附上版本或提交、运行环境、预期结果和脱敏的复现步骤。安全问题通过私密渠道报告。[GitHub Issues](https://github.com/timestone-org/digital-twin/issues) · [安全政策](SECURITY.md)

从 `main` 创建短生命周期分支，把变更限制在关联议题范围。开始编辑前按修改路径阅读上下文和工程规范。提交前运行 `scripts/ci-local.sh --fast`，再跑覆盖修改范围的定向测试。[README](README.md#本地开发与验证) · [工程规范](docs/agents/) · [上下文地图](CONTEXT-MAP.md)

PR 请包含关联 issue、改动动机、验证结果、风险和回滚办法。评审通过后以 squash 方式合并。主干 CI 会在合并后自动运行。[工程协作规范](docs/agents/engineering-workflow.md) · [CI 闸门](docs/agents/ci-gates.md)
