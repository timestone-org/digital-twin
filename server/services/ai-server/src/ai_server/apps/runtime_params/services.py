"""提供 AI 运行参数校验、持久化与启动期加载服务。"""

import asyncio
import re
from collections.abc import Collection
from typing import Protocol

from pydantic import TypeAdapter, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from ai_assistant import runtime_params_store as assistant_store
from ai_assistant.settings import Settings as Assistant
from ai_server.apps.runtime_params.catalog import ASSISTANT, KNOWLEDGE, Spec
from ai_server.apps.runtime_params.schemas import (
    Changes,
    Item,
    Override,
    Section,
    Value,
)
from knowledge_server import runtime_params_store as knowledge_store
from knowledge_server.apps.knowledge.services.chunking.ports import (
    WINDOW_HEADROOM,
)
from knowledge_server.settings import Settings as Knowledge
from lib.auth import CallerContext
from lib.db import Database, PoolProfile
from lib.errors import Conflict, FieldError, ValidationFailed
from lib.logging import get_logger
from lib.utils.timeutils import utcnow

_logger = get_logger("ai_server.runtime_params")
_CODEC = TypeAdapter(dict[str, Override])  # 参数覆盖记录编解码器
# 值为零时跟随主配置项的参数键
_ASSISTANT_FOLLOW_KEYS = frozenset({"vision_timeout_s", "embedding_timeout_s"})


class _ParamStore(Protocol):
    """定义运行参数覆盖存储读写协议。"""

    async def read_overrides(
        self, session: AsyncSession, *, should_lock: bool = False
    ) -> dict[str, object]:
        """读取参数覆盖记录。Args: session, should_lock。"""
        ...

    async def append_overrides(
        self,
        session: AsyncSession,
        overrides: dict[str, object],
        actor_id: str,
    ) -> None:
        """写入新的参数覆盖记录。Args: session, overrides, actor_id。"""
        ...


def _scope(defaults: Assistant | Knowledge) -> Section:
    """判定配置所属的运行参数模块。Args: defaults。"""
    return "knowledge" if isinstance(defaults, Knowledge) else "assistant"


def _store(section: Section) -> _ParamStore:
    """获取指定模块对应的参数存储。Args: section。"""
    return knowledge_store if section == "knowledge" else assistant_store


def _specs(section: Section) -> tuple[Spec, ...]:
    """获取指定模块的参数规格目录。Args: section。"""
    return KNOWLEDGE if section == "knowledge" else ASSISTANT


def _account_name(caller: CallerContext, actor: str) -> str | None:
    """提取可展示的操作者用户名。Args: caller, actor。"""
    if caller.username in ("", actor):
        return None
    return caller.username


def _default(spec: Spec, settings: Assistant | Knowledge) -> Value:
    """获取单项参数的默认配置值。Args: spec, settings。"""
    value: object = getattr(settings, spec.key)
    if (
        value is None
        and isinstance(settings, Assistant)
        and spec.key in _ASSISTANT_FOLLOW_KEYS
    ):
        return 0.0
    if isinstance(value, (str, int, float)):
        return value
    raise ValueError(spec.key)


def _rejected(key: str, code: str, message: str) -> ValidationFailed:
    """构造字段级参数校验失败异常。Args: key, code, message。"""
    return ValidationFailed(
        message,
        details=(
            FieldError(field=f"values.{key}", code=code, message=message),
        ),
    )


def _validate(spec: Spec, value: Value) -> None:
    """校验单项参数的类型与取值范围。Args: spec, value。"""
    if spec.kind == "switch" and isinstance(value, bool):
        return
    if (
        spec.kind == "text"
        and isinstance(value, str)
        and spec.minimum <= len(value) <= spec.maximum
        and (spec.key != "mineru_lang" or re.fullmatch("[a-zA-Z0-9_-]+", value))
    ):
        return
    if (
        not isinstance(value, (bool, str))
        and spec.minimum <= value <= spec.maximum
        and (
            spec.kind == "float"
            or (spec.kind == "int" and isinstance(value, int))
        )
    ):
        return
    raise _rejected(
        spec.key, "runtime_param_invalid", f"{spec.label}的类型或范围不正确"
    )


def validate_changes(defaults: Assistant | Knowledge, changes: Changes) -> None:
    """校验运行参数变更是否合法。Args: defaults, changes。"""
    specs = {spec.key: spec for spec in _specs(_scope(defaults))}
    for key, value in changes.values.items():
        spec = specs.get(key)
        if spec is None:
            raise _rejected(
                key, "runtime_param_unknown", "参数不在本模块可编辑范围内"
            )
        _validate(spec, value)


def _apply[Config: Assistant | Knowledge](
    defaults: Config,
    stored: dict[str, Override],
    *,
    validated_keys: Collection[str] = (),
) -> Config:
    """将参数覆盖记录应用到默认配置。

    Args: defaults, stored, validated_keys。
    """
    updates: dict[str, Value | None] = {}
    for spec in _specs(_scope(defaults)):
        if spec.key not in stored:
            continue
        value = stored[spec.key].value
        if spec.key not in validated_keys:
            _validate(spec, value)
        if (
            isinstance(defaults, Assistant)
            and spec.key in _ASSISTANT_FOLLOW_KEYS
            and value == 0
        ):
            updates[spec.key] = None
        else:
            updates[spec.key] = value
    if not updates:
        return defaults
    try:
        result = type(defaults).model_validate(
            {**defaults.model_dump(), **updates}
        )
    except ValidationError as error:
        first = error.errors()[0] if error.errors() else None
        field = str(first["loc"][0]) if first and first.get("loc") else "values"
        raise ValidationFailed(
            "参数组合无效，请核对推理强度、预览和解析时限。",
            details=(
                FieldError(
                    field=f"values.{field}",
                    code="runtime_param_combination_invalid",
                    message="参数组合无效，请核对关联上限或合法取值",
                ),
            ),
        ) from None
    if isinstance(result, Knowledge):
        if result.chunk_min_tokens > result.embedding_max_input_tokens:
            raise _rejected(
                "chunk_min_tokens",
                "runtime_param_combination_invalid",
                "分块最小长度不能超过嵌入输入窗口",
            )
        max_overlap = (
            max(1, int(result.embedding_max_input_tokens * WINDOW_HEADROOM))
            // 2
        )
        if result.chunk_overlap_chars > max_overlap:
            raise _rejected(
                "chunk_overlap_chars",
                "runtime_param_combination_invalid",
                "分块重叠字符数不能超过嵌入有效窗口的一半",
            )
    return result


async def _read_stored(
    session: AsyncSession, section: Section, *, should_lock: bool = False
) -> dict[str, Override]:
    """读取并解析指定模块的覆盖记录。Args: session, section, should_lock。"""
    raw = await _store(section).read_overrides(session, should_lock=should_lock)
    return _CODEC.validate_python(raw) if raw else {}


def describe(
    defaults: Assistant | Knowledge, stored: dict[str, Override]
) -> list[Item]:
    """组装模块参数及覆盖状态列表。Args: defaults, stored。"""
    section = _scope(defaults)
    items: list[Item] = []
    for spec in _specs(section):
        row = stored.get(spec.key)
        default = _default(spec, defaults)
        items.append(
            Item(
                section=section,
                key=spec.key,
                label=spec.label,
                hint=spec.hint,
                unit=spec.unit,
                minimum=float(spec.minimum),
                maximum=float(spec.maximum),
                step=0.1 if spec.kind == "float" else 1,
                kind=spec.kind,
                env_name=f"{section}_{spec.key}".upper(),
                write_code=f"{section}:manage",
                default_value=default,
                value=row.value if row else default,
                previous_value=row.previous if row else None,
                is_overridden=row is not None,
                updated_by=row.actor if row else None,
                updated_by_name=row.username if row else None,
                updated_at=row.time if row else None,
            )
        )
    return items


async def read(
    session: AsyncSession, defaults: Assistant | Knowledge
) -> list[Item]:
    """读取指定模块的全部参数及覆盖状态。Args: session, defaults。"""
    return describe(defaults, await _read_stored(session, _scope(defaults)))


async def has_knowledge_dimension_override(session: AsyncSession) -> bool:
    """判断知识库是否存在嵌入维数覆盖。Args: session。"""
    return "embedding_dimensions" in await _read_stored(session, "knowledge")


def _merge_changes(
    defaults: Assistant | Knowledge,
    before: dict[str, Override],
    caller: CallerContext,
    changes: Changes,
) -> dict[str, Override]:
    """合并参数变更与既有覆盖记录。

    Args: defaults, before, caller, changes。
    """
    section = _scope(defaults)
    actor = str(caller.user_id)
    username = _account_name(caller, actor)
    after = before.copy()
    specs = {spec.key: spec for spec in _specs(section)}
    for key, value in changes.values.items():
        spec = specs[key]
        default = _default(spec, defaults)
        if value == default:
            after.pop(key, None)
        elif key not in before or value != before[key].value:
            after[key] = Override(
                value=value,
                previous=before[key].value if key in before else default,
                actor=actor,
                username=username,
                time=utcnow(),
            )
    return after


async def update(
    session: AsyncSession,
    defaults: Assistant | Knowledge,
    caller: CallerContext,
    changes: Changes | None,
    *,
    allow_dimension_reset: bool = True,
    is_validated: bool = False,
) -> list[Item]:
    """保存或重置指定模块的参数覆盖。

    Args: session, defaults, caller, changes, allow_dimension_reset,
        is_validated。
    """
    section = _scope(defaults)
    if changes is not None and not is_validated:
        validate_changes(defaults, changes)
    before = await _read_stored(session, section, should_lock=True)
    if (
        changes is None
        and section == "knowledge"
        and not allow_dimension_reset
        and "embedding_dimensions" in before
    ):
        raise Conflict("嵌入维数覆盖刚发生变更，请刷新后重试")
    after = (
        _merge_changes(defaults, before, caller, changes)
        if changes is not None
        else {}
    )
    validated_keys = changes.values.keys() if changes is not None else ()
    candidate = _apply(defaults, after, validated_keys=validated_keys)
    await _check_vector_layout(session, candidate, before, after, changes)
    if before != after:
        actor = str(caller.user_id)
        serialized = _CODEC.dump_python(after, mode="json")
        await _store(section).append_overrides(session, serialized, actor)
        _log_change(section, actor, before, changes)
    return describe(defaults, after)


async def _check_vector_layout(
    session: AsyncSession,
    candidate: Assistant | Knowledge,
    before: dict[str, Override],
    after: dict[str, Override],
    changes: Changes | None,
) -> None:
    """校验目标嵌入维数是否具备匹配的向量布局。

    Args: session, candidate, before, after, changes。
    """
    if not isinstance(candidate, Knowledge):
        return
    dimension_changed = before.get("embedding_dimensions") != after.get(
        "embedding_dimensions"
    ) or (changes is not None and "embedding_dimensions" in changes.values)
    if dimension_changed and not await knowledge_store.supports_width(
        session, candidate.embedding_dimensions
    ):
        raise _rejected(
            "embedding_dimensions",
            "runtime_param_vector_layout_missing",
            "部署中没有匹配的向量表，请先扩展向量布局。已保存的参数保持不变。",
        )


def _log_change(
    section: Section,
    actor: str,
    before: dict[str, Override],
    changes: Changes | None,
) -> None:
    """记录运行参数更新或重置日志。Args: section, actor, before, changes。"""
    if changes is None:
        _logger.info(
            "ai_runtime_params_reset",
            "AI 运行参数已恢复默认",
            section=section,
            removed=len(before),
            actor=actor,
        )
        return
    _logger.info(
        "ai_runtime_params_updated",
        "AI 运行参数已更新",
        section=section,
        keys=sorted(changes.values),
        actor=actor,
    )


async def _load[Config: Assistant | Knowledge](defaults: Config) -> Config:
    """加载并应用已保存的参数覆盖配置。Args: defaults。"""
    profile = PoolProfile(
        pool_size=1,
        max_overflow=0,
        connect_timeout_s=defaults.db_connect_timeout_s,
        statement_timeout_ms=defaults.db_statement_timeout_ms,
        lock_timeout_ms=defaults.db_lock_timeout_ms,
    )
    database = Database(
        dsn=defaults.dsn(),
        profile=profile,
        search_path=defaults.db_schema,
        schema_translate_map=defaults.db_schema_translate_map(
            (defaults.db_schema,)
        ),
    )
    try:
        async with database.session() as session:
            stored = await _read_stored(session, _scope(defaults))
            return _apply(defaults, stored)
    finally:
        await database.dispose()


def _can_share_startup_db(assistant: Assistant, knowledge: Knowledge) -> bool:
    """判断两模块启动参数加载是否可复用同一临时数据库连接。

    Args: assistant, knowledge。
    """
    return (
        assistant.dsn() == knowledge.dsn()
        and assistant.db_engine == knowledge.db_engine
        and assistant.namespace_config() == knowledge.namespace_config()
    )


async def _load_pair(
    assistant: Assistant, knowledge: Knowledge
) -> tuple[Assistant, Knowledge]:
    """在单次事件循环中加载两模块参数，连接相同时复用临时连接池。

    Args: assistant, knowledge。
    """
    if not _can_share_startup_db(assistant, knowledge):
        return await _load(assistant), await _load(knowledge)
    profile = PoolProfile(
        pool_size=1,
        max_overflow=0,
        connect_timeout_s=max(
            assistant.db_connect_timeout_s, knowledge.db_connect_timeout_s
        ),
        statement_timeout_ms=max(
            assistant.db_statement_timeout_ms, knowledge.db_statement_timeout_ms
        ),
        lock_timeout_ms=max(
            assistant.db_lock_timeout_ms, knowledge.db_lock_timeout_ms
        ),
    )
    database = Database(
        dsn=assistant.dsn(),
        profile=profile,
        search_path=None,
        schema_translate_map=assistant.db_schema_translate_map(
            (assistant.db_schema, knowledge.db_schema)
        ),
    )
    try:
        async with database.session() as session:
            assistant_stored = await _read_stored(session, "assistant")
        async with database.session() as session:
            knowledge_stored = await _read_stored(session, "knowledge")
        return (
            _apply(assistant, assistant_stored),
            _apply(knowledge, knowledge_stored),
        )
    finally:
        await database.dispose()


def configured[Config: Assistant | Knowledge](defaults: Config) -> Config:
    """返回应用已保存覆盖后的运行配置。Args: defaults。"""
    return asyncio.run(_load(defaults))


def configured_pair(
    assistant: Assistant, knowledge: Knowledge
) -> tuple[Assistant, Knowledge]:
    """返回同时应用助手与知识库已保存覆盖后的运行配置。

    Args: assistant, knowledge。
    """
    return asyncio.run(_load_pair(assistant, knowledge))
