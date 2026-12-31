"""定义权限码目录及角色、用户权限关联数据模型。"""

import uuid
from datetime import datetime
from typing import TYPE_CHECKING

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    ForeignKey,
    Integer,
    Text,
    UniqueConstraint,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column, relationship

from auth_server.apps.auth.models.base import Base
from lib.db import (
    TimestampMixin,
    UuidPrimaryKeyMixin,
    portable_key_string,
    portable_uuid,
    utc_datetime,
    utc_now,
)

if TYPE_CHECKING:
    from auth_server.apps.auth.models.role import Role
    from auth_server.apps.auth.models.user import User

PERMISSION_KINDS = ("view", "manage", "operate", "admin")  # 权限类型取值
_PERMISSION_CODE_MAX = 128  # 权限码唯一索引最大长度


class Permission(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一个权限码定义记录。"""

    __tablename__ = "auth_permissions"

    code: Mapped[str] = mapped_column(
        portable_key_string(_PERMISSION_CODE_MAX), nullable=False
    )
    name: Mapped[str] = mapped_column(Text, nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    group_code: Mapped[str] = mapped_column(Text, nullable=False)
    group_label: Mapped[str] = mapped_column(Text, nullable=False)
    sort_order: Mapped[int] = mapped_column(
        Integer, nullable=False, server_default=text("0")
    )
    kind: Mapped[str] = mapped_column(Text, nullable=False)
    is_builtin: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )

    roles: Mapped[list["Role"]] = relationship(
        secondary="auth.auth_role_permissions",
        back_populates="permissions",
        lazy="noload",
    )
    users: Mapped[list["User"]] = relationship(
        secondary="auth.auth_user_permissions",
        back_populates="permissions",
        lazy="noload",
    )

    __table_args__ = (
        UniqueConstraint("code", name="uq_auth_permissions_code"),
        CheckConstraint("length(code) > 0", name="code_nonempty"),
        CheckConstraint(
            "kind IN ('view', 'manage', 'operate', 'admin')",
            name="kind_valid",
        ),
    )


class RolePermission(Base):
    """表示角色与权限码的关联记录。"""

    __tablename__ = "auth_role_permissions"

    role_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("auth.auth_roles.id", ondelete="CASCADE"),
        primary_key=True,
    )
    permission_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("auth.auth_permissions.id", ondelete="CASCADE"),
        primary_key=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(), nullable=False, server_default=utc_now()
    )


class UserPermission(Base):
    """表示用户直授权限码的关联记录。"""

    __tablename__ = "auth_user_permissions"

    user_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("auth.auth_users.id", ondelete="CASCADE"),
        primary_key=True,
    )
    permission_id: Mapped[uuid.UUID] = mapped_column(
        portable_uuid(),
        ForeignKey("auth.auth_permissions.id", ondelete="CASCADE"),
        primary_key=True,
    )
    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(), nullable=False, server_default=utc_now()
    )
