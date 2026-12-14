"""数据访问。只查询与写入，**不提交**——事务边界归 service 层。"""

from ai_server.apps.llm_providers.crud import (
    assignment,
    credential,
    provider,
)

__all__ = ["assignment", "credential", "provider"]
