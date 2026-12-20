"""模型供应商数据访问模块，仅执行查询与写入而不提交事务。"""

from ai_server.apps.llm_providers.crud import (
    assignment,
    credential,
    provider,
)

__all__ = ["assignment", "credential", "provider"]
