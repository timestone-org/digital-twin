"""供应商接入形态、配置选项与用途匹配关系的校验规则。"""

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

MAX_PARSE_LANG_LENGTH = 32  # OCR 语言标识最大长度
MAX_EMBEDDING_DIMENSIONS = 65_536  # 嵌入向量维数上限
OPTION_DEFAULT_EFFORT = "default_effort"  # 默认推理档位配置键
OPTION_RERANK_DIALECT = "rerank_dialect"  # 重排线形方言配置键

_OPTION_LABELS = {  # 配置键对应的中文名称
    OPTION_DEFAULT_EFFORT: "推理档位",
    OPTION_RERANK_DIALECT: "重排线形",
}
_CLOUD_METADATA_ADDRESSES = frozenset(  # 禁止访问的云元数据地址集合
    {
        ipaddress.ip_address("100.100.100.200"),
        ipaddress.ip_address("fd00:ec2::254"),
    }
)
_MIN_PRINTABLE_ASCII = 32  # 不可打印 ASCII 字符上界


def is_forbidden_outbound_ip(
    address: ipaddress.IPv4Address | ipaddress.IPv6Address,
) -> bool:
    """判断目标 IP 地址是否属于禁止访问的出站地址。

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
    """校验 HTTP/HTTPS 供应商端点地址是否合法。

    Args: kind, base_url。
    """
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
    if kind != PROVIDER_KIND_MINERU and (parsed.query or "?" in base_url):
        return "OpenAI 兼容端点地址不能包含查询参数"
    return None


def validate_provider_url(kind: str, base_url: str) -> str | None:
    """校验供应商端点地址格式与出站安全边界。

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
    """校验端点地址与 API 密钥是否符合接入形态要求。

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
    """校验登记的模型种类是否符合接入形态支持范围。

    Args: spec, kinds。
    """
    if spec.code == PROVIDER_KIND_FUNASR and len(kinds) != 1:
        return "FunASR 供应商须登记一个 2pass 模型"
    rejected = next((one for one in kinds if one not in spec.model_kinds), None)
    if rejected is None:
        return None
    return f"「{spec.label}」登记不了{rejected}模型"


def allowed_options(spec: ProviderKindSpec) -> dict[str, tuple[str, ...]]:
    """获取指定接入形态允许的配置项及其可选值。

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
    """校验供应商扩展配置项是否合法。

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
    """校验单个配置项的取值是否在允许范围内。

    Args: options, key, values。
    """
    found = options.get(key)
    if found is None:
        return None
    if not isinstance(found, str) or found not in values:
        return f"{_OPTION_LABELS.get(key, key)}只能是 {'/'.join(values)}"
    return None


class ModelDimensionsLike(Protocol):
    """模型维数校验所需的只读字段协议。"""

    @property
    def name(self) -> str:
        """模型名称。"""
        ...

    @property
    def kind(self) -> str:
        """模型种类。"""
        ...

    @property
    def dimensions(self) -> int | None:
        """模型输出维数。"""
        ...


def mrl_dimensions_mismatch(
    options: Mapping[str, Any] | None,
    models: Sequence[ModelDimensionsLike],
) -> str | None:
    """校验 Matryoshka 原始维数是否大于嵌入模型的目标维数。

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
    """校验供应商的整体配置是否符合接入形态要求。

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
    """校验供应商接入形态是否支持指定用途。

    Args: spec, purpose。
    """
    if purpose.consumer not in spec.consumers:
        return f"「{spec.label}」这一路{purpose.consumer}那一侧接不了"
    if purpose.kind not in spec.model_kinds:
        return f"「{spec.label}」上没有{purpose.kind}模型这一档"
    return None


def default_effort_of(options: Mapping[str, Any] | None) -> str | None:
    """获取供应商配置中的默认推理档位。

    Args: options。
    """
    if not options:
        return None
    found = options.get(OPTION_DEFAULT_EFFORT)
    return found if isinstance(found, str) else None


def rerank_dialect_of(options: Mapping[str, Any] | None) -> str:
    """获取供应商配置中的重排线形方言，未配置时返回默认值。

    Args: options。
    """
    found = (options or {}).get(OPTION_RERANK_DIALECT)
    return found if isinstance(found, str) and found else DEFAULT_RERANK_DIALECT
