"""验证会话入参校验、可见范围过滤、模型档位校验与列表排序契约。"""

import uuid

import pytest
from pydantic import TypeAdapter, ValidationError

from ai_assistant.apps.chat.crud import DEFAULT_ORDER, session_crud
from ai_assistant.apps.chat.enums import SURFACE_KINDS
from ai_assistant.apps.chat.errors import UnknownModelProfile
from ai_assistant.apps.chat.models.session import (
    SURFACE_REF_MAX_LENGTH,
    TITLE_MAX_LENGTH,
)
from ai_assistant.apps.chat.schemas import (
    SessionCreateIn,
    SessionOut,
    SessionUpdateIn,
)
from ai_assistant.apps.chat.schemas import session as session_schemas
from ai_assistant.apps.chat.services.session_service import (
    ensure_known_profile,
    visible_owner,
)
from lib.auth import CallerContext
from lib.utils.timeutils import utcnow

ASSISTANT_USE = "assistant:use"  # 助手基础使用权限码


def _caller(*codes: str) -> CallerContext:
    """构造携带指定权限码的调用方上下文。

    Args: codes。
    """
    return CallerContext(
        user_id=uuid.uuid4(),
        username="测试员",
        role="operator",
        permissions=frozenset(codes),
    )


@pytest.mark.parametrize("surface_kind", SURFACE_KINDS)
def test_every_registered_surface_kind_is_accepted(surface_kind: str) -> None:
    """验证所有已注册工作面类型均可通过创建入参校验。

    Args: surface_kind。
    """
    payload = SessionCreateIn(surface_kind=surface_kind)
    assert payload.surface_kind == surface_kind


def test_an_unregistered_surface_kind_is_rejected() -> None:
    """验证未注册的工作面类型会被创建入参校验拒绝。"""
    with pytest.raises(ValidationError):
        SessionCreateIn(surface_kind="dashboard-editorr")


def test_the_surface_kinds_reach_the_generated_schema() -> None:
    """验证生成的 JSON Schema 中包含完整工作面枚举集合。"""
    schema = TypeAdapter(SessionCreateIn).json_schema()
    surface = schema["properties"]["surface_kind"]
    assert surface["enum"] == list(SURFACE_KINDS)


def test_a_create_payload_cannot_choose_its_owner() -> None:
    """验证创建会话入参拒绝调用方显式指定归属用户。"""
    with pytest.raises(ValidationError):
        SessionCreateIn.model_validate(
            {"surface_kind": "twin-editor", "user_id": str(uuid.uuid4())}
        )


def test_a_title_wider_than_the_column_is_rejected() -> None:
    """验证超过字段上限的会话标题会被校验拒绝。"""
    with pytest.raises(ValidationError):
        SessionCreateIn(
            surface_kind="twin-editor", title="题" * (TITLE_MAX_LENGTH + 1)
        )


def test_the_input_limits_match_the_column_widths() -> None:
    """验证入参长度上限与数据模型列宽定义一致。"""
    assert session_schemas.TITLE_MAX_LENGTH == TITLE_MAX_LENGTH
    assert session_schemas.SURFACE_REF_MAX_LENGTH == SURFACE_REF_MAX_LENGTH


def test_a_blank_title_is_allowed() -> None:
    """验证创建会话省略标题时默认允许为空字符串。"""
    payload = SessionCreateIn(surface_kind="twin-editor")
    assert payload.title == ""


@pytest.mark.parametrize("field", ["title", "is_archived", "model_profile"])
def test_an_explicit_null_on_a_non_nullable_field_is_rejected(
    field: str,
) -> None:
    """验证更新会话时对不可空字段显式传入空值会被拒绝。

    Args: field。
    """
    with pytest.raises(ValidationError):
        SessionUpdateIn.model_validate({field: None})


def test_an_omitted_field_is_not_a_change() -> None:
    """验证更新入参中未提供的字段不会出现在变更集内。"""
    payload = SessionUpdateIn.model_validate({"is_archived": True})
    assert payload.model_dump(exclude_unset=True) == {"is_archived": True}


def test_an_empty_patch_carries_no_change() -> None:
    """验证空的更新入参生成空变更集。"""
    payload = SessionUpdateIn.model_validate({})
    assert payload.model_dump(exclude_unset=True) == {}


def test_the_list_order_ends_on_a_unique_column() -> None:
    """验证会话列表默认排序以唯一标识列作为稳定兜底键。"""
    rendered = [str(clause) for clause in DEFAULT_ORDER]
    assert rendered == [
        "assistant.chat_sessions.updated_at DESC",
        "assistant.chat_sessions.id ASC",
    ]


def test_a_plain_caller_only_sees_their_own_sessions() -> None:
    """验证普通调用方的可见会话归属限定为其本人。"""
    caller = _caller(ASSISTANT_USE)
    assert visible_owner(caller) == caller.user_id


def test_the_owner_lands_in_the_list_query() -> None:
    """验证指定归属用户时列表查询会追加对应过滤条件。"""
    owner_id = uuid.uuid4()
    statement = session_crud.build_query(
        owner_id=owner_id, surface_kind=None, is_archived=None
    )
    assert "chat_sessions.user_id = " in str(statement)


def test_an_unlimited_owner_leaves_the_query_unfiltered() -> None:
    """验证未限定归属且无其他筛选条件时查询不包含过滤子句。"""
    statement = session_crud.build_query(
        owner_id=None, surface_kind=None, is_archived=None
    )
    assert "WHERE" not in str(statement)


def test_both_filters_narrow_the_list_query() -> None:
    """验证同时指定工作面与归档状态时查询包含两项过滤条件。"""
    statement = session_crud.build_query(
        owner_id=None, surface_kind="dataset-table", is_archived=True
    )
    rendered = str(statement)
    assert "chat_sessions.surface_kind = " in rendered
    assert "chat_sessions.is_archived = true" in rendered


@pytest.mark.parametrize(
    "chosen",
    [
        "01a0649b-760e-769f-8ea2-b81c379730dc",
        "default",
        None,
    ],
)
def test_a_route_on_the_register_or_no_switch_at_all_goes_through(
    chosen: str | None,
) -> None:
    """验证已登记模型档位或未切换档位时校验直接放行。

    Args: chosen。
    """
    known = ("01a0649b-760e-769f-8ea2-b81c379730dc", "default")
    assert ensure_known_profile(chosen, known) is None


def test_a_route_that_is_not_on_the_register_is_refused() -> None:
    """验证切换到未登记模型档位时会抛出未知档位异常。"""
    with pytest.raises(UnknownModelProfile):
        ensure_known_profile("没这一路", ("default",))


def test_an_empty_register_refuses_every_switch() -> None:
    """验证可用档位表为空时拒绝任何档位切换。"""
    with pytest.raises(UnknownModelProfile):
        ensure_known_profile("default", ())


def test_timestamps_leave_as_utc_with_a_trailing_zulu() -> None:
    """验证会话输出模型将时间戳序列化为 UTC Z 结尾格式。"""
    moment = utcnow()
    row = SessionOut(
        id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        title="",
        surface_kind="twin-editor",
        surface_ref=None,
        is_archived=False,
        row_version=1,
        last_error=None,
        created_at=moment,
        updated_at=moment,
    )
    assert row.model_dump(mode="json")["created_at"].endswith("Z")
