"""模型目录共享入口的接口前缀、数据库模式与密钥长度常量。"""

API_PREFIX = "/api/v1/platform"  # 对外管理接口前缀
INTERNAL_PREFIX = "/internal/v1/platform"  # 内部服务接口前缀
DB_SCHEMA = "platform"  # 模型目录所属数据库 schema
LLM_PROVIDER_SECRET_MIN_LENGTH = 32  # 供应商加密密钥最小长度
