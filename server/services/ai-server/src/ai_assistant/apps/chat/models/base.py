"""定义会话域 ORM 模型的声明基类，绑定 assistant schema（ADR-0003）。"""

from ai_assistant.settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)
