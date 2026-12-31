"""定义采集域 ORM 表的声明基类与共享默认值表达式。"""

from lib.db import (
    json_object_default,
    make_declarative_base,
)
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)

EMPTY_JSON = json_object_default()  # 默认空 JSON 对象
