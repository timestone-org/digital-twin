"""本模块的闭合集合：模型种类、供应商的接入形态与用途清单。

⚠ 一律用 CHECK 约束而不是原生 ENUM（database-standard §3）。

⚠ 用途码是**跨服务契约**：助手侧与知识库侧各自复述自己那几条字面量去目录里
查，本服务不依赖它们（服务之间不许互相 import）。三侧逐字一致由前端的
`llm-shapes.contract.spec.ts` 对着三份源码比对；漂开的表现是「界面上分配了、
那一侧却还在用环境变量那一档」，而三边代码单看都对。

⚠ 接入形态同理是跨服务契约：助手复述自己接得了的那几档，前端按它渲染表单。
"""

from dataclasses import dataclass

# 与 llmcore 的 `MODEL_SPEC_KINDS` 逐字一致。嵌入模型与对话模型不通用，
# 拿对话模型名去打 embeddings 端点是一条必然失败的调用
MODEL_KIND_CHAT = "chat"
MODEL_KIND_EMBEDDING = "embedding"
MODEL_KIND_RERANK = "rerank"
MODEL_KIND_PARSER = "parser"
MODEL_KIND_ASR = "asr"
MODEL_KINDS = (
    MODEL_KIND_CHAT,
    MODEL_KIND_EMBEDDING,
    MODEL_KIND_RERANK,
    MODEL_KIND_PARSER,
    MODEL_KIND_ASR,
)

# 登录那一路的认证方式。⚠ 闭合集合；API Key 那一路不落库，它在供应商行上
AUTH_MODE_CHATGPT = "chatgpt"
AUTH_MODES = (AUTH_MODE_CHATGPT,)

# 用途属于哪一个消费方，界面按它分组
CONSUMER_ASSISTANT = "assistant"
CONSUMER_KNOWLEDGE = "knowledge"
CONSUMER_PLATFORM = "platform"
CONSUMERS = (CONSUMER_ASSISTANT, CONSUMER_KNOWLEDGE, CONSUMER_PLATFORM)

# 一路供应商的**接入形态**：它决定这一路要配什么、由谁接得了，也决定消费方
# 那一侧拿哪一个适配器去接。⚠ 形态是**行为**不是取值——加一种形态一定要有一个
# 消费方真接得了它，光在这里加一档只会让界面配得出、那一侧一句话都说不出来
PROVIDER_KIND_OPENAI_COMPAT = "openai_compat"
PROVIDER_KIND_MINERU = "mineru"
PROVIDER_KIND_FUNASR = "funasr"
PROVIDER_KIND_CODEX_OAUTH = "codex_oauth"


# 重排的**线形方言**：重排不在 OpenAI 兼容口径里，各家的路径与请求体不同。
# ⚠ 与 llmcore 的 `RERANK_DIALECTS` 逐字一致：这边配得出而那边没装的话，
# 表现是「界面上选得中、调用时说不认识」，而两边代码单看都对
RERANK_DIALECT_JINA = "jina"
RERANK_DIALECT_DASHSCOPE = "dashscope"


@dataclass(frozen=True)
class RerankDialectSpec:
    """一套重排线形在目录上的样子。"""

    code: str
    label: str
    description: str


# ⚠ 第一个是默认那一路：没配方言的存量供应商按它解
RERANK_DIALECTS: tuple[RerankDialectSpec, ...] = (
    RerankDialectSpec(
        code=RERANK_DIALECT_JINA,
        label="Jina 兼容",
        description=(
            "打 `{端点}/rerank`，请求体是 "
            "`{model, query, documents, top_n}`。"
            "Jina、Cohere、TEI、Xinference、vLLM 都说这一套"
        ),
    ),
    RerankDialectSpec(
        code=RERANK_DIALECT_DASHSCOPE,
        label="阿里云百炼原生",
        description=(
            "百炼的重排不在兼容口径里，挂在原生面上：端点要填到 "
            "`https://dashscope.aliyuncs.com/api/v1` 这一层"
        ),
    ),
)

RERANK_DIALECT_CODES: tuple[str, ...] = tuple(
    one.code for one in RERANK_DIALECTS
)
DEFAULT_RERANK_DIALECT = RERANK_DIALECT_CODES[0]


@dataclass(frozen=True)
class ProviderPreset:
    """建一路供应商时能一键填上的一套取值。纯便利，不入库。"""

    code: str
    label: str
    base_url: str


@dataclass(frozen=True)
class ProviderKindSpec:
    """一种接入形态在目录上的样子：配什么、接得了什么。"""

    code: str
    label: str
    description: str
    # 是否需要端点地址
    is_endpoint_required: bool
    # 要不要先走一次登录。⚠ 登录态在**消费方**那一侧（令牌要在每次调用前
    # 可续期），目录里只记「这一路是要登录的」
    is_login_required: bool
    # 这一形态登记得了哪几种模型
    model_kinds: tuple[str, ...]
    # 哪几个消费方接得了这一形态。⚠ 分配时按它拦：指给一个接不了它的消费方，
    # 表现是「界面上分配了、那一侧却一直在用环境变量那一档」
    consumers: tuple[str, ...]
    # 可调的推理档位；空表示这一形态没有这一档
    efforts: tuple[str, ...] = ()
    # 这一形态配得出哪几套重排线形；空表示它登记不了重排模型。
    # ⚠ 由后端下发而不是前端写死：漂开的表现是「界面上选得中、保存时 422」
    rerank_dialects: tuple[RerankDialectSpec, ...] = ()
    presets: tuple[ProviderPreset, ...] = ()


# ⚠ 推理档位与助手的 `REASONING_EFFORTS` 逐字一致：漂开的表现是界面上选得中
# 的档位被端点回一条 400，而那条 400 里不会提到是哪一格
CODEX_EFFORTS = ("low", "medium", "high", "xhigh")

PROVIDER_KINDS: tuple[ProviderKindSpec, ...] = (
    ProviderKindSpec(
        code=PROVIDER_KIND_OPENAI_COMPAT,
        label="OpenAI 兼容端点",
        description=(
            "按 token 计费的 API Key 那一路：填端点地址与密钥，"
            "登记这一路上要用的几个模型。阿里云百炼就是这一种"
        ),
        is_endpoint_required=True,
        is_login_required=False,
        model_kinds=(MODEL_KIND_CHAT, MODEL_KIND_EMBEDDING, MODEL_KIND_RERANK),
        consumers=CONSUMERS,
        rerank_dialects=RERANK_DIALECTS,
        presets=(
            ProviderPreset(
                code="dashscope",
                label="阿里云百炼",
                # ⚠ 只是个起手值：百炼现在推业务空间专属域名，形如
                # `https://{业务空间id}.cn-beijing.maas.aliyuncs.com/…`，
                # 那一段只有部署方自己知道
                base_url="https://dashscope.aliyuncs.com/compatible-mode/v1",
            ),
        ),
    ),
    ProviderKindSpec(
        code=PROVIDER_KIND_MINERU,
        label="MinerU 文档解析",
        description=(
            "使用部署地址与专用密钥解析 PDF 和扫描件。"
            "保存后在知识库文档解析用途中选择此部署。"
        ),
        is_endpoint_required=True,
        is_login_required=False,
        model_kinds=(MODEL_KIND_PARSER,),
        consumers=(CONSUMER_KNOWLEDGE,),
    ),
    ProviderKindSpec(
        code=PROVIDER_KIND_FUNASR,
        label="FunASR 语音识别",
        description="使用 FunASR WebSocket 端点为知识库对话提供语音转写。",
        is_endpoint_required=True,
        is_login_required=False,
        model_kinds=(MODEL_KIND_ASR,),
        consumers=(CONSUMER_KNOWLEDGE,),
    ),
    ProviderKindSpec(
        code=PROVIDER_KIND_CODEX_OAUTH,
        label="Codex 订阅",
        description=(
            "用 ChatGPT 订阅账号直连 Codex 后端，不按 token 计费：不填密钥，"
            "改为在这一行上走一次设备码登录。助手与知识库都可使用；"
            "助手看图需为支持图片的模型勾选「接图」"
        ),
        is_endpoint_required=False,
        is_login_required=True,
        # ⚠ 只有对话模型：这一路打的不是 embeddings 端点，登记了也没人读得到
        model_kinds=(MODEL_KIND_CHAT,),
        # ⚠ 两个消费方各有一张形态 → 适配器的表，都接得了这一路（ADR-0041）。
        # 放行一个接不了的消费方等于「分配得上、那一侧永远沿用环境变量」
        consumers=(CONSUMER_ASSISTANT, CONSUMER_KNOWLEDGE),
        efforts=CODEX_EFFORTS,
    ),
)

PROVIDER_KIND_CODES: tuple[str, ...] = tuple(one.code for one in PROVIDER_KINDS)


def provider_kind_of(code: str) -> ProviderKindSpec | None:
    """按码取形态；未登记给 `None`。

    Args: code。
    """
    return next((one for one in PROVIDER_KINDS if one.code == code), None)


@dataclass(frozen=True)
class PurposeSpec:
    """一个用途在目录上的样子。"""

    code: str
    label: str
    description: str
    # 这个用途吃哪一种模型
    kind: str
    consumer: str
    # 只有接图的模型才配得上它
    is_vision_required: bool = False
    # 没分配时那一侧还有没有环境变量那一档兜底。⚠ 为假即「不分配就是不启用」，
    # 界面按它说话——说反了的话，人会去翻一个根本不存在的环境变量
    has_env_default: bool = True


PURPOSES: tuple[PurposeSpec, ...] = (
    PurposeSpec(
        code="assistant.chat",
        label="对话",
        description="助手每一轮对话走的模型；也是工具调用与计划循环用的那一路",
        kind=MODEL_KIND_CHAT,
        consumer=CONSUMER_ASSISTANT,
    ),
    PurposeSpec(
        code="assistant.workflow",
        label="工作流助手",
        description="用于设计分析工作流和根据算子反馈提出优化建议，需要单独分配。",
        kind=MODEL_KIND_CHAT,
        consumer=CONSUMER_ASSISTANT,
        has_env_default=False,
    ),
    PurposeSpec(
        code="assistant.vision",
        label="看图",
        description="带截图的那一轮走的模型；单价与延迟都高得多，只在需要时才用",
        kind=MODEL_KIND_CHAT,
        consumer=CONSUMER_ASSISTANT,
        is_vision_required=True,
    ),
    PurposeSpec(
        code="assistant.summary",
        label="折叠摘要",
        description="把滑出窗口的旧对话折成一段摘要的后台调用，可以用便宜的模型",
        kind=MODEL_KIND_CHAT,
        consumer=CONSUMER_ASSISTANT,
    ),
    PurposeSpec(
        code="assistant.embedding",
        label="长期记忆嵌入",
        description="助手记住的口径按它转成向量做检索；换模型会让旧向量作废",
        kind=MODEL_KIND_EMBEDDING,
        consumer=CONSUMER_ASSISTANT,
    ),
    PurposeSpec(
        code="knowledge.chat",
        label="对话与 agentic 检索",
        description="知识库对话页与 agentic 检索策略共用的模型",
        kind=MODEL_KIND_CHAT,
        consumer=CONSUMER_KNOWLEDGE,
    ),
    PurposeSpec(
        code="knowledge.embedding",
        label="文档嵌入",
        description="文档切块后按它转成向量；已建库的向量钉在建库那一刻的模型上",
        kind=MODEL_KIND_EMBEDDING,
        consumer=CONSUMER_KNOWLEDGE,
    ),
    PurposeSpec(
        code="knowledge.parse",
        label="知识库文档解析",
        description="使用 MinerU 解析 PDF 和扫描件，保留页码、表格和插图。",
        kind=MODEL_KIND_PARSER,
        consumer=CONSUMER_KNOWLEDGE,
    ),
    PurposeSpec(
        code="knowledge.asr",
        label="知识库语音识别",
        description="识别知识库对话中麦克风采集的语音。",
        kind=MODEL_KIND_ASR,
        consumer=CONSUMER_KNOWLEDGE,
    ),
    PurposeSpec(
        code="knowledge.rerank",
        label="检索重排",
        description=(
            "混合召回之后按它把候选重排一次再截断；只排序不落库，"
            "换模型不作废任何存量向量、也不用重建索引"
        ),
        kind=MODEL_KIND_RERANK,
        consumer=CONSUMER_KNOWLEDGE,
        # ⚠ 这一路只有目录一个来源：不分配就是不启用，检索按融合名次给出结果
        has_env_default=False,
    ),
    PurposeSpec(
        code="platform.embedding",
        label="点位智能搜索嵌入",
        description=(
            "采集点位智能检索（挑点弹窗与对话搜点）使用的嵌入模型；"
            "未单独指定时沿用「知识库 · 文档嵌入」；更改后需重新生成向量"
        ),
        kind=MODEL_KIND_EMBEDDING,
        consumer=CONSUMER_PLATFORM,
        has_env_default=False,
    ),
)

PURPOSE_CODES: tuple[str, ...] = tuple(one.code for one in PURPOSES)


def purpose_of(code: str) -> PurposeSpec | None:
    """按码取用途；未登记给 `None`。

    Args: code。
    """
    return next((one for one in PURPOSES if one.code == code), None)


def sql_values(values: tuple[str, ...]) -> str:
    """把闭合集合摊成 CHECK 约束里的值列表。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)
