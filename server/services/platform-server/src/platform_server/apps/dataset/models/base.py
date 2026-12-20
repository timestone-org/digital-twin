"""提供数据台账 ORM 模型的声明基类，绑定 platform schema。"""

from lib.db import make_declarative_base
from platform_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)
