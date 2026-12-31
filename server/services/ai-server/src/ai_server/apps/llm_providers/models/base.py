"""模型供应商表的声明基类，绑定所属数据库 schema。"""

from ai_server.catalog_settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)
