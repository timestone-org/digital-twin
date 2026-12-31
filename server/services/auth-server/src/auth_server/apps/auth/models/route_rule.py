"""定义路由与权限码映射规则的数据模型。"""

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    Index,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from auth_server.apps.auth.models.base import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_array,
    portable_key_string,
    text_array_default,
)

MATCH_MODES = ("all", "any")  # 权限码匹配模式
HTTP_METHODS = (  # 支持的 HTTP 方法
    "GET",
    "POST",
    "PUT",
    "PATCH",
    "DELETE",
    "HEAD",
    "OPTIONS",
    "*",
)
_PATH_PATTERN_MAX = 512  # 路径模式最大长度
_HTTP_METHOD_MAX = 16  # HTTP 方法名最大长度
_MATCH_MODE_MAX = 16  # 匹配模式最大长度


class RouteRule(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一条请求路径、方法与权限码的匹配规则。"""

    __tablename__ = "auth_route_rules"

    path_pattern: Mapped[str] = mapped_column(
        portable_key_string(_PATH_PATTERN_MAX), nullable=False
    )
    http_method: Mapped[str] = mapped_column(
        portable_key_string(_HTTP_METHOD_MAX), nullable=False
    )
    permission_codes: Mapped[list[str]] = mapped_column(
        portable_array(Text),
        nullable=False,
        default=list,
        server_default=text_array_default(),
    )
    match_mode: Mapped[str] = mapped_column(
        portable_key_string(_MATCH_MODE_MAX),
        nullable=False,
        server_default=text("'all'"),
    )
    priority: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    is_enabled: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("true")
    )
    is_builtin: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)

    __table_args__ = (
        UniqueConstraint(
            "path_pattern",
            "http_method",
            name="uq_auth_route_rules_path_pattern_http_method",
        ),
        CheckConstraint(
            "match_mode IN ('all', 'any')", name="match_mode_valid"
        ),
        CheckConstraint(
            "http_method IN ('GET','POST','PUT','PATCH','DELETE',"
            "'HEAD','OPTIONS','*')",
            name="http_method_valid",
        ),
        CheckConstraint(
            "length(path_pattern) > 0", name="path_pattern_nonempty"
        ),
        Index(
            "ix_auth_route_rules_priority",
            text("priority DESC"),
            postgresql_where=text("is_enabled"),
        ),
    )
