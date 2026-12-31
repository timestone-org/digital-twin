"""验证助手 ORM 表结构、字段清单与状态枚举同数据库迁移定义一致。"""

from ai_assistant.apps.chat.enums import (
    MESSAGE_ROLES,
    STEP_KINDS,
    STEP_STATES,
    SURFACE_KINDS,
    sql_values,
)
from ai_assistant.apps.chat.models import (
    Base,
    ChatMessage,
    ChatSession,
    ChatStep,
)
from ai_assistant.runtime_params_store import AssistantRuntimeParamChange
from ai_assistant.settings import DB_SCHEMA


def test_every_table_lives_in_the_services_own_schema() -> None:
    """验证所有模型表均归属于助手服务自有 schema。"""
    schemas = {table.schema for table in Base.metadata.tables.values()}
    assert schemas == {DB_SCHEMA}


def test_the_four_tables_are_registered() -> None:
    """验证四个核心业务表均已注册到模型元数据。"""
    names = {table.name for table in Base.metadata.tables.values()}
    assert names == {
        "chat_sessions",
        "chat_messages",
        "chat_steps",
        "knowledge_chunks",
    }


def test_session_columns_match_the_migration() -> None:
    """验证会话表列名集合与数据库迁移定义一致。"""
    columns = {column.name for column in ChatSession.__table__.columns}
    assert columns == {
        "id",
        "user_id",
        "title",
        "surface_kind",
        "surface_ref",
        "model_profile",
        "reasoning_effort",
        "is_archived",
        "row_version",
        "last_error",
        "plan_json",
        "summary_json",
        "created_at",
        "updated_at",
    }


def test_message_columns_match_the_migration() -> None:
    """验证消息表列名集合与数据库迁移定义一致。"""
    columns = {column.name for column in ChatMessage.__table__.columns}
    assert columns == {
        "id",
        "session_id",
        "seq",
        "role",
        "content_json",
        "usage_json",
        "created_at",
        "updated_at",
    }


def test_step_columns_match_the_migration() -> None:
    """验证步骤表列名集合与数据库迁移定义一致。"""
    columns = {column.name for column in ChatStep.__table__.columns}
    assert columns == {
        "id",
        "message_id",
        "seq",
        "kind",
        "name",
        "state",
        "input_json",
        "output_json",
        "error",
        "started_at",
        "ended_at",
        "created_at",
        "updated_at",
    }


def test_closed_sets_are_spelled_the_same_way_in_sql() -> None:
    """验证闭合集合转化的 SQL 字面量与约束定义保持一致。"""
    assert sql_values(SURFACE_KINDS).count(",") == len(SURFACE_KINDS) - 1
    assert sql_values(MESSAGE_ROLES) == "'user', 'assistant', 'tool'"
    assert sql_values(STEP_KINDS) == "'model', 'server_tool', 'client_tool'"
    assert sql_values(STEP_STATES).startswith("'running'")


def test_runtime_params_table_matches_migration() -> None:
    """验证运行时参数变更表的归属 schema 与列名与迁移一致。"""
    table = AssistantRuntimeParamChange.__table__
    assert table.schema == DB_SCHEMA
    assert {column.name for column in table.columns} == {
        "revision",
        "overrides",
        "actor_id",
        "created_at",
    }


def test_the_waiting_state_exists_because_resume_may_land_elsewhere() -> None:
    """验证步骤状态枚举包含可持久化的待客户端响应状态。"""
    assert "awaiting_client" in STEP_STATES
