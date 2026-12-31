"""模型供应商领域的枚举常量、接入形态与用途定义。"""

from dataclasses import dataclass

MODEL_KIND_CHAT = "chat"  # 对话模型种类
MODEL_KIND_EMBEDDING = "embedding"  # 嵌入模型种类
MODEL_KIND_RERANK = "rerank"  # 重排模型种类
MODEL_KIND_PARSER = "parser"  # 文档解析模型种类
MODEL_KIND_ASR = "asr"  # 语音识别模型种类
MODEL_KINDS = (  # 支持的模型种类集合
    MODEL_KIND_CHAT,
    MODEL_KIND_EMBEDDING,
    MODEL_KIND_RERANK,
    MODEL_KIND_PARSER,
    MODEL_KIND_ASR,
)

AUTH_MODE_CHATGPT = "chatgpt"  # ChatGPT 订阅认证方式
AUTH_MODES = (AUTH_MODE_CHATGPT,)  # 支持的认证方式集合

CONSUMER_ASSISTANT = "assistant"  # 助手消费方
CONSUMER_KNOWLEDGE = "knowledge"  # 知识库消费方
CONSUMER_PLATFORM = "platform"  # 平台消费方
# 支持的消费方集合
CONSUMERS = (CONSUMER_ASSISTANT, CONSUMER_KNOWLEDGE, CONSUMER_PLATFORM)

PROVIDER_KIND_OPENAI_COMPAT = "openai_compat"  # OpenAI 兼容接入形态
PROVIDER_KIND_MINERU = "mineru"  # MinerU 文档解析接入形态
PROVIDER_KIND_FUNASR = "funasr"  # FunASR 语音识别接入形态
PROVIDER_KIND_CODEX_OAUTH = "codex_oauth"  # Codex 订阅登录接入形态

RERANK_DIALECT_JINA = "jina"  # Jina 兼容重排线形方言
RERANK_DIALECT_DASHSCOPE = "dashscope"  # 阿里云百炼原生重排线形方言


@dataclass(frozen=True)
class RerankDialectSpec:
    """重排线形方言的描述信息。"""

    code: str
    label: str
    description: str


RERANK_DIALECTS: tuple[RerankDialectSpec, ...] = (  # 重排线形方言列表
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

RERANK_DIALECT_CODES: tuple[str, ...] = tuple(  # 重排线形方言编码集合
    one.code for one in RERANK_DIALECTS
)
DEFAULT_RERANK_DIALECT = RERANK_DIALECT_CODES[0]  # 默认重排线形方言


@dataclass(frozen=True)
class ProviderPreset:
    """新建供应商时的预设配置。"""

    code: str
    label: str
    base_url: str


@dataclass(frozen=True)
class ProviderKindSpec:
    """供应商接入形态的能力与配置规格。"""

    code: str
    label: str
    description: str
    # 是否需要端点地址
    is_endpoint_required: bool
    # 是否需要先完成登录认证
    is_login_required: bool
    # 支持登记的模型种类
    model_kinds: tuple[str, ...]
    # 支持接入的消费方集合
    consumers: tuple[str, ...]
    # 可选推理档位集合
    efforts: tuple[str, ...] = ()
    # 支持的重排线形方言列表
    rerank_dialects: tuple[RerankDialectSpec, ...] = ()
    presets: tuple[ProviderPreset, ...] = ()


CODEX_EFFORTS = ("low", "medium", "high", "xhigh")  # Codex 推理档位集合

PROVIDER_KINDS: tuple[ProviderKindSpec, ...] = (  # 支持的接入形态列表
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
        model_kinds=(MODEL_KIND_CHAT,),
        consumers=(CONSUMER_ASSISTANT, CONSUMER_KNOWLEDGE),
        efforts=CODEX_EFFORTS,
    ),
)

# 支持的接入形态编码集合
PROVIDER_KIND_CODES: tuple[str, ...] = tuple(one.code for one in PROVIDER_KINDS)


def provider_kind_of(code: str) -> ProviderKindSpec | None:
    """按编码查询供应商接入形态规格。

    Args: code。
    """
    return next((one for one in PROVIDER_KINDS if one.code == code), None)


@dataclass(frozen=True)
class PurposeSpec:
    """模型用途的描述与约束规格。"""

    code: str
    label: str
    description: str
    # 用途所需的模型种类
    kind: str
    consumer: str
    # 是否要求模型支持视觉输入
    is_vision_required: bool = False
    # 未分配时是否存在环境变量默认配置
    has_env_default: bool = True


PURPOSES: tuple[PurposeSpec, ...] = (  # 支持的模型用途列表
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

# 支持的模型用途编码集合
PURPOSE_CODES: tuple[str, ...] = tuple(one.code for one in PURPOSES)


def purpose_of(code: str) -> PurposeSpec | None:
    """按编码查询模型用途规格。

    Args: code。
    """
    return next((one for one in PURPOSES if one.code == code), None)


def sql_values(values: tuple[str, ...]) -> str:
    """将字符串集合格式化为 SQL 列表字面量。

    Args: values。
    """
    return ", ".join(f"'{value}'" for value in values)
