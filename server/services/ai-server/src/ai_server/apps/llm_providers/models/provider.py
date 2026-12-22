"""供应商表模型，记录接入形态、连接配置与已登记模型清单。"""

from typing import Any

from sqlalchemy import Boolean, CheckConstraint, String, Text, text
from sqlalchemy.orm import Mapped, mapped_column

from ai_server.apps.llm_providers.enums import (
    PROVIDER_KIND_CODES,
    PROVIDER_KIND_FUNASR,
    PROVIDER_KIND_OPENAI_COMPAT,
    sql_values,
)
from ai_server.apps.llm_providers.models.base import Base
from lib.db import (
    DialectSql,
    TimestampMixin,
    UuidPrimaryKeyMixin,
    json_array_default,
    portable_json,
    portable_key_string,
    text_default,
)

API_KEY_HINT_CHARS = 4  # 密钥尾号展示字符数
API_KEY_HINT_MAX_LENGTH = 16  # 密钥尾号字段最大长度
_NAME_MAX_LENGTH = 128  # 供应商名称唯一索引最大长度
_KIND_MAX_LENGTH = 32  # 接入形态字段最大长度


class LlmProvider(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """供应商记录，名称全局唯一。"""

    __tablename__ = "llm_providers"

    name: Mapped[str] = mapped_column(
        portable_key_string(_NAME_MAX_LENGTH), nullable=False, unique=True
    )
    # 接入形态
    kind: Mapped[str] = mapped_column(
        portable_key_string(_KIND_MAX_LENGTH),
        nullable=False,
        server_default=text(f"'{PROVIDER_KIND_OPENAI_COMPAT}'"),
    )
    base_url: Mapped[str | None] = mapped_column(Text, nullable=True)
    api_key_enc: Mapped[str | None] = mapped_column(Text, nullable=True)
    api_key_hint: Mapped[str] = mapped_column(
        String(API_KEY_HINT_MAX_LENGTH), nullable=False, server_default=""
    )
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("true")
    )
    # 透传给上游端点的额外请求参数
    extra_body_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(is_none_as_null=True), nullable=True
    )
    # 接入形态专属配置项
    options_json: Mapped[dict[str, Any] | None] = mapped_column(
        portable_json(is_none_as_null=True), nullable=True
    )
    # 已登记的模型清单
    models_json: Mapped[list[Any]] = mapped_column(
        portable_json(),
        nullable=False,
        default=list,
        server_default=json_array_default(),
    )
    notes: Mapped[str] = mapped_column(
        Text, nullable=False, server_default=text_default("")
    )
    # 最近修改的用户标识
    updated_by: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        CheckConstraint("length(name) > 0", name="name_nonempty"),
        CheckConstraint(
            f"kind IN ({sql_values(PROVIDER_KIND_CODES)})", name="kind_known"
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    f"(kind = '{PROVIDER_KIND_FUNASR}' "
                    "AND base_url ~ '^wss?://') "
                    f"OR (kind <> '{PROVIDER_KIND_FUNASR}' "
                    "AND base_url ~ '^https?://')"
                ),
                mysql=(
                    f"(kind = '{PROVIDER_KIND_FUNASR}' "
                    "AND REGEXP_LIKE(base_url, '^wss?://')) "
                    f"OR (kind <> '{PROVIDER_KIND_FUNASR}' "
                    "AND REGEXP_LIKE(base_url, '^https?://'))"
                ),
            ),
            name="base_url_matches_kind",
        ),
        CheckConstraint(
            DialectSql(
                postgresql="jsonb_typeof(models_json) = 'array'",
                mysql="JSON_TYPE(models_json) = 'ARRAY'",
            ),
            name="models_are_an_array",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    "extra_body_json IS NULL "
                    "OR jsonb_typeof(extra_body_json) = 'object'"
                ),
                mysql=(
                    "extra_body_json IS NULL "
                    "OR JSON_TYPE(extra_body_json) = 'OBJECT'"
                ),
            ),
            name="extra_body_is_an_object",
        ),
        CheckConstraint(
            DialectSql(
                postgresql=(
                    "options_json IS NULL "
                    "OR jsonb_typeof(options_json) = 'object'"
                ),
                mysql=(
                    "options_json IS NULL "
                    "OR JSON_TYPE(options_json) = 'OBJECT'"
                ),
            ),
            name="options_are_an_object",
        ),
    )
