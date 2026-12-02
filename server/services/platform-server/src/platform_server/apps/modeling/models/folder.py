"""模型版本的文件夹。"""

from sqlalchemy import CheckConstraint, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import TimestampMixin, UuidPrimaryKeyMixin
from platform_server.apps.modeling.models.base import Base, EagerDefaultsMixin


class ModelingVersionFolder(
    UuidPrimaryKeyMixin, TimestampMixin, EagerDefaultsMixin, Base
):
    """在共享建模域内整理模型版本。"""

    __tablename__ = "modeling_version_folders"
    __table_args__ = (
        UniqueConstraint("name"),
        CheckConstraint("length(btrim(name)) > 0", name="name_nonempty"),
    )

    name: Mapped[str] = mapped_column(Text, nullable=False)
