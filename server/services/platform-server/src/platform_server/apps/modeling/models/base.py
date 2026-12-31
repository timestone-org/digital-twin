"""分析建模模块的声明基类与通用时间混入。"""

from datetime import datetime
from typing import Any, ClassVar

from sqlalchemy.orm import Mapped, mapped_column

from lib.db import make_declarative_base, utc_datetime, utc_now
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)


class EagerDefaultsMixin:
    """支持服务端默认值的模型混入。"""

    __mapper_args__: ClassVar[dict[str, Any]] = {"eager_defaults": True}


class CreatedAtMixin(EagerDefaultsMixin):
    """仅记录创建时刻的模型混入。"""

    created_at: Mapped[datetime] = mapped_column(
        utc_datetime(),
        nullable=False,
        server_default=utc_now(),
    )
