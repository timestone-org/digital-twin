"""定义大屏组态数据表共用的声明基类与默认空 JSON 表达式。"""

from sqlalchemy import text

from lib.db import make_declarative_base
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)

EMPTY_JSON = text("'{}'::jsonb")  # 空对象默认值
EMPTY_JSON_ARRAY = text("'[]'::jsonb")  # 空数组默认值
