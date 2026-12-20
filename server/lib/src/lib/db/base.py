"""提供数据库声明基类构造器与统一约束命名约定。"""

from sqlalchemy import MetaData
from sqlalchemy.orm import DeclarativeBase

NAMING_CONVENTION: dict[str, str] = {  # 约束与索引命名约定
    "pk": "pk_%(table_name)s",
    "fk": "fk_%(table_name)s_%(column_0_name)s",
    "uq": "uq_%(table_name)s_%(column_0_N_name)s",
    "ck": "ck_%(table_name)s_%(constraint_name)s",
    "ix": "ix_%(table_name)s_%(column_0_N_name)s",
}


def make_declarative_base(schema: str) -> type[DeclarativeBase]:
    """创建绑定指定 schema 的声明基类。

    Args: schema（目标模式名）。
    """

    class Base(DeclarativeBase):
        """绑定目标 schema 与命名约定的声明基类。"""

        metadata = MetaData(schema=schema, naming_convention=NAMING_CONVENTION)

    return Base
