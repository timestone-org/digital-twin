"""模型凭据模块数据表的声明基类。"""

from ai_assistant.settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)
