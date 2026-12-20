"""分析建模模块的声明基类与通用时间混入。"""

from datetime import datetime
from typing import Any, ClassVar

from sqlalchemy import DateTime, func
from sqlalchemy.orm import Mapped, mapped_column

from lib.db import make_declarative_base
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)


class EagerDefaultsMixin:
    """支持服务端默认值的模型混入。"""

    __mapper_args__: ClassVar[dict[str, Any]] = {"eager_defaults": True}


class CreatedAtMixin(EagerDefaultsMixin):
    """仅记录创建时刻的模型混入。"""

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        nullable=False,
        server_default=func.now(),
    )
