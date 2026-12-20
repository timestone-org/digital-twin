"""提供 `collect` schema 数据表的声明基类（ADR-0003）。"""

from collector_server.migration_settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)
