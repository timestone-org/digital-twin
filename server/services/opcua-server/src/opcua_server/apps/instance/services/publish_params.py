"""提供推送参数的读取、恢复与版本化更新服务。"""

from dataclasses import dataclass

from pydantic import TypeAdapter

from lib.auth import CallerContext
from lib.errors import FieldError, ValidationFailed
from lib.logging import get_logger
from lib.utils.timeutils import utcnow
from opcua_server.apps.instance.crud import publish_params as store
from opcua_server.apps.instance.schemas.publish_params import (
    PublishOverride,
    PublishParamOut,
    PublishPatch,
)
from opcua_server.container import Container
from opcua_server.settings import (
    PUBLISH_MAX_NODES_CEILING,
    PUBLISH_WINDOW_CEILING_MS,
    PUBLISH_WINDOW_FLOOR_MS,
)

_logger = get_logger("opcua.publish_params")
_CODEC = TypeAdapter(dict[str, PublishOverride])  # 推送参数覆盖配置编解码器


@dataclass(frozen=True)
class _ParamSpec:
    """描述单个推送参数的约束与展示元数据。"""

    key: str
    label: str
    unit: str
    minimum: int
    maximum: int
    hint: str


_SPECS: tuple[_ParamSpec, ...] = (  # 可配置推送参数的元数据定义
    _ParamSpec(
        key="publish_window_ms",
        label="合并窗口",
        unit="ms",
        minimum=PUBLISH_WINDOW_FLOOR_MS,
        maximum=PUBLISH_WINDOW_CEILING_MS,
        hint="同一窗口内每个节点只发布最后一次变化。",
    ),
    _ParamSpec(
        key="publish_max_nodes",
        label="每批节点数",
        unit="个",
        minimum=1,
        maximum=PUBLISH_MAX_NODES_CEILING,
        hint="按实例分批推送，最大批量受实时服务限制。",
    ),
)
_SPEC_BY_KEY = {spec.key: spec for spec in _SPECS}  # 按参数键索引的元数据映射


def _account_name(caller: CallerContext, actor: str) -> str | None:
    """过滤未核验的调用方用户名。Args: caller, actor。"""
    if caller.is_service or caller.username in ("", actor):
        return None
    return caller.username


def _describe(
    container: Container, stored: dict[str, PublishOverride]
) -> list[PublishParamOut]:
    """组合默认配置与覆盖记录生成参数视图列表。Args: container, stored。"""
    items: list[PublishParamOut] = []
    for spec in _SPECS:
        default: int = getattr(container.settings, spec.key)
        row = stored.get(spec.key)
        items.append(
            PublishParamOut(
                key=spec.key,
                label=spec.label,
                env_name="OPCUA_" + spec.key.upper(),
                unit=spec.unit,
                minimum=spec.minimum,
                maximum=spec.maximum,
                hint=spec.hint,
                value=row.value if row else default,
                default_value=default,
                previous_value=row.previous if row else None,
                is_overridden=row is not None,
                updated_at=row.time if row else None,
                updated_by=row.actor if row else None,
                updated_by_name=row.username if row else None,
            )
        )
    return items


def _apply(
    container: Container, revision: int, stored: dict[str, PublishOverride]
) -> list[PublishParamOut]:
    """将指定版本的推送参数应用到运行态推送器。

    Args: container, revision, stored。
    """
    items = _describe(container, stored)
    if revision > 0:
        container.values.configure(revision, items[0].value, items[1].value)
    return items


def _merge(
    container: Container,
    before: dict[str, PublishOverride],
    caller: CallerContext,
    patch: PublishPatch,
) -> dict[str, PublishOverride]:
    """校验并合并推送参数变更。Args: container, before, caller, patch。"""
    actor = str(caller.user_id)
    username = _account_name(caller, actor)
    after = before.copy()
    for key, value in patch.values.items():
        spec = _SPEC_BY_KEY.get(key)
        if spec is None or not spec.minimum <= value <= spec.maximum:
            message = "推送参数名称或范围无效"
            raise ValidationFailed(
                message,
                details=(
                    FieldError(
                        field=f"values.{key}",
                        code="runtime_param_invalid",
                        message=message,
                    ),
                ),
            )
        default: int = getattr(container.settings, key)
        if value == default:
            after.pop(key, None)
        elif key not in before or value != before[key].value:
            after[key] = PublishOverride(
                value=value,
                previous=before[key].value if key in before else default,
                actor=actor,
                username=username,
                time=utcnow(),
            )
    return after


async def read(container: Container) -> list[PublishParamOut]:
    """读取当前推送参数并同步至运行态。Args: container。"""
    async with container.database.session() as session:
        revision, raw = await store.read_latest(session)
    stored = _CODEC.validate_python(raw) if raw else {}
    return _apply(container, revision, stored)


async def restore(container: Container) -> None:
    """恢复最近一次已提交的推送参数配置。Args: container。"""
    await read(container)


async def update(
    container: Container, caller: CallerContext, patch: PublishPatch | None
) -> list[PublishParamOut]:
    """更新或重置推送参数并同步运行态配置。Args: container, caller, patch。"""
    actor = str(caller.user_id)
    async with container.database.session() as session:
        revision, raw = await store.read_latest(session, should_lock=True)
        before = _CODEC.validate_python(raw) if raw else {}
        after = (
            _merge(container, before, caller, patch)
            if patch is not None
            else {}
        )
        if after != before:
            payload = _CODEC.dump_python(after, mode="json")
            revision = await store.append(session, payload, actor)
            _log_change(actor, before, patch)
    return _apply(container, revision, after)


def _log_change(
    actor: str,
    before: dict[str, PublishOverride],
    patch: PublishPatch | None,
) -> None:
    """记录推送参数变更或重置日志。Args: actor, before, patch。"""
    if patch is None:
        _logger.info(
            "opcua_publish_params_reset",
            "OPC UA 推送参数已恢复默认",
            removed=len(before),
            actor=actor,
        )
        return
    _logger.info(
        "opcua_publish_params_updated",
        "OPC UA 推送参数已更新",
        keys=sorted(patch.values),
        actor=actor,
    )
