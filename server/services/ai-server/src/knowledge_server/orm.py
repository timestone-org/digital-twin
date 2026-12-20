"""提供绑定 knowledge schema 的知识库服务 ORM 声明基类。"""

from knowledge_server.settings import DB_SCHEMA
from lib.db import make_declarative_base

Base = make_declarative_base(DB_SCHEMA)
