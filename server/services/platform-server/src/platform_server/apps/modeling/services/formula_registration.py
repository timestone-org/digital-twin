"""将指定模型版本一键注册为库公式并建立绑定关系。"""

import re
import uuid
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.dataset.services import (
    KEY_PATTERN,
    FormulaCreateIn,
    FormulaDefOut,
    FormulaParamSpec,
    library_service,
)
from platform_server.apps.modeling.models import (
    ModelingBinding,
    ModelVersion,
)
from platform_server.apps.modeling.services import binding_service
from platform_server.apps.modeling.services.jsonshape import (
    as_dict,
    as_list,
    as_text,
)
from platform_server.apps.modeling.services.management_guard import (
    require_active_version,
)
from platform_server.apps.modeling.services.model_schema import entry_keys_of
from platform_server.apps.modeling.services.pipeline_service import Actor

PARAM_COLUMN = "column"  # 可进入特征矩阵的列形参类型标识
_KEY_SHAPE = re.compile(KEY_PATTERN)  # 合法形参名字符集模式
_MAX_PARAM_LENGTH = 64  # 形参名最大长度
_DISALLOWED_PARAM_CHARS = re.compile(r"[\s@'\"(),.:{}\[\]]+")  # 形参名非法字符


@dataclass(frozen=True)
class RegisteredFormula:
    """一键注册结果，包含新建公式条目与绑定记录。"""

    formula: FormulaDefOut
    binding: ModelingBinding


async def register_formula(
    session: AsyncSession,
    *,
    version_id: uuid.UUID,
    fx_code: str,
    actor: Actor,
) -> RegisteredFormula:
    """将可上线模型版本注册为库公式并建立绑定。

    Args: session, version_id, fx_code, actor。
    """
    version = await require_active_version(session, version_id)
    binding_service.require_bindable_version(version)
    params, features = _params_and_features_of(version)
    formula = await library_service.create_formula(
        session,
        payload=FormulaCreateIn(
            code=fx_code,
            name=version.name,
            expression=expression_of(fx_code, params),
            params=[
                FormulaParamSpec(name=name, kind=PARAM_COLUMN)
                for name in params
            ],
            description=f"由模型「{version.name}」第 {version.version} 版计算",
        ),
    )
    binding = await binding_service.insert_binding(
        session,
        fx_code=fx_code,
        version=version,
        params=params,
        features=features,
        actor=actor,
    )
    return RegisteredFormula(formula=formula, binding=binding)


def expression_of(fx_code: str, params: list[str]) -> str:
    """生成调用指定公式的表达式文本。Args: fx_code, params。"""
    slots = ", ".join(f"{{{name}}}" for name in params)
    return f"PREDICT('{fx_code}', {slots})"


def _params_and_features_of(
    version: ModelVersion,
) -> tuple[list[str], list[str]]:
    """按入口契约顺序解析模型版本的公式形参名与特征列键。Args: version。"""
    signature = dict(version.signature_json)
    features = entry_keys_of(
        signature, [str(item) for item in version.feature_keys]
    )
    labels = _labels_of(signature)
    chosen = [
        _named(key, labels.get(key, ""), position)
        for position, key in enumerate(features)
    ]
    return _deduplicated(chosen, features), features


def param_names_of(version: ModelVersion) -> list[str]:
    """按入口契约顺序生成模型版本的公式形参名列表。Args: version。"""
    params, _ = _params_and_features_of(version)
    return params


def _labels_of(signature: dict[str, object]) -> dict[str, str]:
    """提取入口列键名到显示名的映射。Args: signature。"""
    found: dict[str, str] = {}
    for item in as_list(signature.get("inputs")):
        column = as_dict(item)
        found[as_text(column.get("key"))] = as_text(column.get("label"))
    return found


def _sanitize_name(raw: str, fallback: str) -> str:
    """将标识规整为满足长度与字符集要求的合法形参名。Args: raw, fallback。"""
    cleaned = _DISALLOWED_PARAM_CHARS.sub("_", raw).strip("_")
    candidate = cleaned[:_MAX_PARAM_LENGTH]
    if candidate and _KEY_SHAPE.match(candidate):
        return candidate
    return fallback


def _named(key: str, label: str, position: int) -> str:
    """为指定入口列确定候选形参名。Args: key, label, position。"""
    if label and len(label) <= _MAX_PARAM_LENGTH and _KEY_SHAPE.match(label):
        return label
    return _sanitize_name(key, f"x{position + 1}")


def _deduplicated(chosen: list[str], keys: list[str]) -> list[str]:
    """消除候选形参名列表中的重复项。Args: chosen, keys。"""
    seen: dict[str, int] = {}
    for name in chosen:
        seen[name] = seen.get(name, 0) + 1
    first_pass = [
        _sanitize_name(key, f"x{position + 1}") if seen[name] > 1 else name
        for position, (name, key) in enumerate(zip(chosen, keys, strict=True))
    ]
    used: set[str] = set()
    resolved: list[str] = []
    for candidate in first_pass:
        if candidate not in used:
            used.add(candidate)
            resolved.append(candidate)
            continue
        suffix = 2
        while True:
            tag = f"_{suffix}"
            numbered = f"{candidate[: _MAX_PARAM_LENGTH - len(tag)]}{tag}"
            if numbered not in used:
                used.add(numbered)
                resolved.append(numbered)
                break
            suffix += 1
    return resolved
