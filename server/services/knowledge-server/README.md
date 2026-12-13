# knowledge-server

知识库。它拥有自己的文档、块与向量，对上出检索面，对内跑摄取管线。

设计见 [`docs/KNOWLEDGE_BASE_DESIGN.md`](../../../docs/KNOWLEDGE_BASE_DESIGN.md)，
决策见 ADR-0032、0035、0043、0045 及[知识库内部决策](docs/adr/)。

## 跑起来

```bash
cd server/services/knowledge-server
uv run alembic upgrade head              # 升级 knowledge schema
uv run knowledge-server                  # api 角色，默认 8009
KNOWLEDGE_APP_ROLE=worker uv run knowledge-server   # worker 角色，跑摄取
```

配置见 `.env.example`。

对话技能、固定目录与上下文预算见
[知识库技能接入指南](../../../docs/KNOWLEDGE_SKILLS.md)。
内建知识检索与实时数据技能使用标准 `SKILL.md`，附加包复制到技能目录后重启 API 即可使用。

## 向量索引（硬依赖）

[ADR-0045](../../../docs/adr/0045-向量与关键词索引改为硬依赖.md) 要求安装 pgvector 和 pg_trgm。迁移创建基础向量表与并行的 2048 维半精度布局。API 与 worker 必须能够访问相同的模型目录与对象存储。

换模型或调整维数时按[整库重嵌流程](../../../docs/KNOWLEDGE_BASE_GUIDE.md#135-切换嵌入模型)核对目标空间，后台完整生成后才切换。缺少有效嵌入模型或维数不匹配时，新文档摄取失败。

## 语音输入（可选）

对话页的麦克风由本服务中继至 FunASR（ADR-0038）。优先使用模型目录的 `knowledge.asr` 分配。未分配时才使用下面的环境变量，停用已分配的供应商会关闭语音。

```bash
KNOWLEDGE_ASR_ENABLED=true
KNOWLEDGE_ASR_URL=ws://asr.example.test:10095 # 换成部署的 ws:// 或 wss:// 地址
KNOWLEDGE_ASR_HOTWORDS=                       # 可选，原样交给 FunASR
```

开关开着却没给地址 = 启动即失败。各项时限（连接 / 等终稿 / 浏览器空闲 / 一句话
上限）见 `.env.example`。⚠ 上线要重跑 auth 种子，否则 `/speech/ws` 一律 403；
浏览器开麦另要 HTTPS 或 localhost，那是浏览器的规矩。

## 它不做什么

- **不读别的服务的库。** 外部系统来源经对方的 HTTP 面拿数据。
- **不回调 ai-assistant。** 助手是它的消费方，不是它的依赖。
- 解析错误和永久失败需人工重新解析。对象存储明确标记可重试的临时读取故障由队列重新认领，详见[摄取不变式](CONTEXT.md#3-不变式)。

## 导出 openapi

```bash
uv run python scripts/export_openapi.py            # 重新生成
uv run python scripts/export_openapi.py --check    # 与代码比对，CI 用
```
