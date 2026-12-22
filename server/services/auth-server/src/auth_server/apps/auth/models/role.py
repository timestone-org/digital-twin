"""定义认证模块的角色数据模型。"""

from typing import TYPE_CHECKING

from sqlalchemy import Boolean, CheckConstraint, Text, UniqueConstraint, text
from sqlalchemy.orm import Mapped, mapped_column, relationship

from auth_server.apps.auth.models.base import Base
from lib.db import TimestampMixin, UuidPrimaryKeyMixin, portable_key_string

if TYPE_CHECKING:
    from auth_server.apps.auth.models.permission import Permission
    from auth_server.apps.auth.models.user import User

_ROLE_NAME_MAX = 128  # 角色名称唯一索引最大长度


class Role(UuidPrimaryKeyMixin, TimestampMixin, Base):
    """表示一个权限角色记录。"""

    __tablename__ = "auth_roles"

    name: Mapped[str] = mapped_column(
        portable_key_string(_ROLE_NAME_MAX), nullable=False
    )
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    is_builtin: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default=text("false")
    )

    users: Mapped[list["User"]] = relationship(
        back_populates="role", lazy="noload"
    )
    permissions: Mapped[list["Permission"]] = relationship(
        secondary="auth.auth_role_permissions",
        back_populates="roles",
        lazy="noload",
    )

    __table_args__ = (
        UniqueConstraint("name", name="uq_auth_roles_name"),
        CheckConstraint("length(name) > 0", name="name_nonempty"),
    )
