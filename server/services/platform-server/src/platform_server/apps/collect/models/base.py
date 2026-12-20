"""定义采集域 ORM 表的声明基类与共享默认值表达式。"""

from sqlalchemy import text

from lib.db import make_declarative_base
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)

EMPTY_JSON = text("'{}'::jsonb")  # 默认空 JSON 对象
