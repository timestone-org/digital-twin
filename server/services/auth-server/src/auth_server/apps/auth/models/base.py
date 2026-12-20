"""提供认证模块 ORM 模型共用的声明基类（ADR-0003）。"""

from auth_server.settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)
