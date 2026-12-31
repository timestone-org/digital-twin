"""定义大屏组态数据表共用的声明基类与默认空 JSON 表达式。"""

from lib.db import (
    json_array_default,
    json_object_default,
    make_declarative_base,
)
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)

EMPTY_JSON = json_object_default()  # 空对象默认值
EMPTY_JSON_ARRAY = json_array_default()  # 空数组默认值
