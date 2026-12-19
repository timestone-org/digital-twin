"""接入形态与「这一路配了什么」对不对得上，一处判定。

⚠ 写入面（建一路时的 schema 校验）与更新面（改一路时按库里那一格的形态判）
共用这一份。各写一份的结果是：建的时候拦住了、改的时候放过去，而放过去的那一行
在消费方那一侧解不出任何东西，界面上却显示配好了。

⚠ 一律**返回一句话而不是抛**：调用方各自决定这是一条 422 还是一条 400。
"""

import ipaddress
from collections.abc import Mapping, Sequence
from typing import Any, Protocol
from urllib.parse import urlsplit

from ai_server.apps.llm_providers.enums import (
    DEFAULT_RERANK_DIALECT,
    MODEL_KIND_EMBEDDING,
    PROVIDER_KIND_FUNASR,
    PROVIDER_KIND_MINERU,
    PROVIDER_KIND_OPENAI_COMPAT,
    ProviderKindSpec,
    PurposeSpec,
)
from llmcore.catalog import OPTION_MRL_SOURCE_DIMENSIONS
from llmcore.funasr import is_funasr_url

# 推理档位落在这一格里。⚠ 形态之间的键不通用：`options` 的形状由形态说了算
MAX_PARSE_LANG_LENGTH = 32
MAX_EMBEDDING_DIMENSIONS = 65_536
OPTION_DEFAULT_EFFORT = "default_effort"
# 重排线形落在这一格里。⚠ 与 llmcore 的 `OPTION_RERANK_DIALECT` 逐字一致。
# ⚠ 配在**供应商**上而不是模型上：方言说的是「打哪个路径、什么请求体」，
# 它跟着端点走——挂在模型上的话，同一路上配两个重排模型就能配出两套互相
# 矛盾的线形，而只有一套打得通
OPTION_RERANK_DIALECT = "rerank_dialect"

# 每一格配置在报错里叫什么。⚠ 报「配置项 xxx 不对」指不回界面上哪一格
_OPTION_LABELS = {
    OPTION_DEFAULT_EFFORT: "推理档位",
    OPTION_RERANK_DIALECT: "重排线形",
}
_CLOUD_METADATA_ADDRESSES = frozenset(
    {
        ipaddress.ip_address("100.100.100.200"),
        ipaddress.ip_address("fd00:ec2::254"),
    }
)
_MIN_PRINTABLE_ASCII = 32


def is_forbidden_outbound_ip(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    """判断目标 IP 是否属于云元数据、链路本地、未指定或组播地址（ADR-0057）。

    ⚠ 允许私网与环回地址：现场内网部署常将 Ollama/vLLM/MinerU/FunASR 放在
    本机或内网网段，只拦截云元数据、链路本地与非单播地址。

    Args: address。
    """
    if isinstance(address, ipaddress.IPv6Address) and address.ipv4_mapped:
        address = address.ipv4_mapped
    return (
        ipaddress.ip_address(address.packed) in _CLOUD_METADATA_ADDRESSES
        or address.is_link_local
        or address.is_multicast
        or address.is_unspecified
    )


def _validate_http_provider_url(kind: str, base_url: str) -> str | None:
    if any(ord(ch) <= _MIN_PRINTABLE_ASCII for ch in base_url):
        return "端点地址不能包含空白或控制字符"
    try:
        parsed = urlsplit(base_url)
        port = parsed.port
    except ValueError:
        return "端点地址格式不合法"
    if (
        not parsed.hostname
        or port == 0
        or parsed.username is not None
        or parsed.password is not None
        or parsed.fragment
        or "#" in base_url
    ):
        return "端点地址不能包含凭据、非法端口或片段标识"
    if parsed.scheme not in ("http", "https"):
        return "端点地址须使用 http:// 或 https://"
    # MinerU 网关允许 ?model=...，OpenAI 兼容端点拼接 /models 禁止查询串
    if kind != PROVIDER_KIND_MINERU and (parsed.query or "?" in base_url):
        return "OpenAI 兼容端点地址不能包含查询参数"
    return None


def validate_provider_url(kind: str, base_url: str) -> str | None:
    """校验供应商端点 URL 形态与静态出站目标安全边界；合法返回 None。

    Args: kind, base_url。
    """
    if kind == PROVIDER_KIND_FUNASR:
        if not is_funasr_url(base_url):
            return (
                "FunASR 地址须使用 ws:// 或 wss://，并省略凭据、查询参数和片段"
            )
    else:
        http_error = _validate_http_provider_url(kind, base_url)
        if http_error is not None:
            return http_error
    parsed = urlsplit(base_url)
    try:
        literal = ipaddress.ip_address(parsed.hostname or "")
    except ValueError:
        return None
    if is_forbidden_outbound_ip(literal):
        return "端点地址禁止指向云元数据、链路本地或非单播地址"
    return None


def endpoint_mismatch(
    spec: ProviderKindSpec, *, base_url: str | None, has_api_key: bool
) -> str | None:
    """端点与密钥这两格配得对不对。

    Args: spec, base_url, has_api_key。
    """
    if not spec.is_endpoint_required:
        return (
            f"「{spec.label}」不填端点与密钥，它靠登录拿令牌"
            if base_url is not None or has_api_key
            else None
        )
    if not base_url:
        return f"「{spec.label}」要填端点地址"
    url_error = validate_provider_url(spec.code, base_url)
    if url_error is not None:
        return url_error
    if spec.code == PROVIDER_KIND_FUNASR:
        return None
    return None if has_api_key else f"「{spec.label}」要填 API 密钥"


def model_kinds_mismatch(
    spec: ProviderKindSpec, kinds: Sequence[str]
) -> str | None:
    """登记的模型种类这一形态吃不吃得下。

    Args: spec, kinds（逐个模型的种类）。
    """
    if spec.code == PROVIDER_KIND_FUNASR and len(kinds) != 1:
        return "FunASR 供应商须登记一个 2pass 模型"
    rejected = next((one for one in kinds if one not in spec.model_kinds), None)
    if rejected is None:
        return None
    return f"「{spec.label}」登记不了{rejected}模型"


def allowed_options(spec: ProviderKindSpec) -> dict[str, tuple[str, ...]]:
    """这一形态认得哪几格配置，各格的取值又限在哪几个里。

    ⚠ 一处算出来、写入面与读出面共用：各写一份的结果是界面上摆得出的那一格
    保存时被拒，而那句话指不回是哪一格多余。

    Args: spec。
    """
    made: dict[str, tuple[str, ...]] = {}
    if spec.efforts:
        made[OPTION_DEFAULT_EFFORT] = spec.efforts
    if spec.rerank_dialects:
        made[OPTION_RERANK_DIALECT] = tuple(
            one.code for one in spec.rerank_dialects
        )
    return made


def options_mismatch(
    spec: ProviderKindSpec, options: Mapping[str, Any] | None
) -> str | None:
    """形态自己那几格配置对不对。

    ⚠ 未登记的键一律拒而不是忽略：忽略掉的那一格在界面上填了、存了、
    读回来还在，唯独没有任何一侧会读它。

    Args: spec, options。
    """
    if not options:
        return None
    if spec.code == PROVIDER_KIND_MINERU:
        return _mineru_options_mismatch(options)
    if (
        spec.code == PROVIDER_KIND_OPENAI_COMPAT
        and OPTION_MRL_SOURCE_DIMENSIONS in options
    ):
        source: object = options[OPTION_MRL_SOURCE_DIMENSIONS]
        if (
            type(source) is not int
            or not 1 <= source <= MAX_EMBEDDING_DIMENSIONS
        ):
            return "Matryoshka 原始维数须是有效的正整数"
        options = {
            key: value
            for key, value in options.items()
            if key != OPTION_MRL_SOURCE_DIMENSIONS
        }
    allowed = allowed_options(spec)
    if not allowed:
        return f"「{spec.label}」没有可配的选项" if options else None
    unknown = next((one for one in options if one not in allowed), None)
    if unknown is not None:
        return f"「{spec.label}」不认识配置项「{unknown}」"
    return next(
        (
            rejected
            for key, values in allowed.items()
            if (rejected := _value_mismatch(options, key, values)) is not None
        ),
        None,
    )


def _mineru_options_mismatch(options: Mapping[str, Any]) -> str | None:
    """校验 OCR 语言与识别开关。Args: options。"""
    if options.keys() - {"lang", "formula_enabled", "table_enabled"}:
        return "MinerU 选项仅支持 OCR 语言、公式和表格识别"
    lang = options.get("lang", "ch")
    if (
        not isinstance(lang, str)
        or not lang.strip()
        or len(lang) > MAX_PARSE_LANG_LENGTH
    ):
        return "OCR 语言须为 1 到 32 个字符"
    if any(
        not isinstance(options.get(key, True), bool)
        for key in ("formula_enabled", "table_enabled")
    ):
        return "公式和表格识别必须是开关"
    return None


def _value_mismatch(
    options: Mapping[str, Any], key: str, values: tuple[str, ...]
) -> str | None:
    """一格配置的取值在不在闭合集合里；没配这一格就放行。

    Args: options, key, values。
    """
    found = options.get(key)
    if found is None:
        return None
    if not isinstance(found, str) or found not in values:
        # ⚠ 没登记名字的那一格退回键名，不抛：这一条跑在请求路径上，
        # 一个漏写的标签不该把一次 422 变成一条 500
        return f"{_OPTION_LABELS.get(key, key)}只能是 {'/'.join(values)}"
    return None


class ModelDimensionsLike(Protocol):
    """校验 Matryoshka 原始维数与模型输出维数关系所需字段。"""

    @property
    def name(self) -> str: ...

    @property
    def kind(self) -> str: ...

    @property
    def dimensions(self) -> int | None: ...


def mrl_dimensions_mismatch(
    options: Mapping[str, Any] | None,
    models: Sequence[ModelDimensionsLike],
) -> str | None:
    """校验 Matryoshka 原始维数严格大于已登记嵌入模型的目标维数。

    ⚠ 与运行期 `ModelCatalog.embedding_on` 保持同一条口径：原始维数小于等于
    模型目标维数会在读侧静默返回 None。

    Args: options, models。
    """
    if not options or OPTION_MRL_SOURCE_DIMENSIONS not in options:
        return None
    source: object = options[OPTION_MRL_SOURCE_DIMENSIONS]
    if type(source) is not int:
        return None
    for model in models:
        if (
            model.kind == MODEL_KIND_EMBEDDING
            and model.dimensions is not None
            and source <= model.dimensions
        ):
            return (
                f"Matryoshka 原始维数（{source}）必须大于嵌入模型"
                f"「{model.name}」的维数（{model.dimensions}）"
            )
    return None


def shape_mismatch(
    spec: ProviderKindSpec,
    *,
    base_url: str | None,
    has_api_key: bool,
    model_kinds: Sequence[str],
    options: Mapping[str, Any] | None,
    models: Sequence[ModelDimensionsLike] = (),
) -> str | None:
    """这一路整体配得对不对；第一条不对就返回，给人一次改一格。

    Args: spec, base_url, has_api_key, model_kinds, options, models。
    """
    return (
        endpoint_mismatch(spec, base_url=base_url, has_api_key=has_api_key)
        or model_kinds_mismatch(spec, model_kinds)
        or options_mismatch(spec, options)
        or mrl_dimensions_mismatch(options, models)
    )


def purpose_mismatch(
    spec: ProviderKindSpec, purpose: PurposeSpec
) -> str | None:
    """这一形态接不接得了这个用途。

    ⚠ 消费方那一侧接不了的形态在这里就拦下：放行的话分配写得进去、那一侧
    却仍在用环境变量那一档，而两边代码单看都对。

    Args: spec, purpose。
    """
    if purpose.consumer not in spec.consumers:
        return f"「{spec.label}」这一路{purpose.consumer}那一侧接不了"
    if purpose.kind not in spec.model_kinds:
        return f"「{spec.label}」上没有{purpose.kind}模型这一档"
    return None


def default_effort_of(options: Mapping[str, Any] | None) -> str | None:
    """这一路配的推理档位；没配给 `None`。

    Args: options。
    """
    if not options:
        return None
    found = options.get(OPTION_DEFAULT_EFFORT)
    return found if isinstance(found, str) else None


def rerank_dialect_of(options: Mapping[str, Any] | None) -> str:
    """这一路配的重排线形；没配给默认那一路。

    ⚠ 给默认而不是空串：这一格是后加的，存量的每一路都没有它，而它们打的
    正是默认那一套线形。

    Args: options。
    """
    found = (options or {}).get(OPTION_RERANK_DIALECT)
    return found if isinstance(found, str) and found else DEFAULT_RERANK_DIALECT
