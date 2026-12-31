"""定义 OPC UA 实例域数据表的声明基类。"""

from lib.db import make_declarative_base
from opcua_server.settings import DB_SCHEMA

Base = make_declarative_base(DB_SCHEMA)
