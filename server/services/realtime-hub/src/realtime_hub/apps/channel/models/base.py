"""通道域 ORM 声明基类定义。"""

from lib.db import make_declarative_base
from realtime_hub.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)
