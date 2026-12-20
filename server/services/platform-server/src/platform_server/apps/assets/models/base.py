"""提供素材模块数据表的声明基类（见 ADR-0003）。"""

from lib.db import make_declarative_base
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)
