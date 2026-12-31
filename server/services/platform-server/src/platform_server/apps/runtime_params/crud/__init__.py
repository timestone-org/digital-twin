"""运行参数数据访问层导出。"""

from platform_server.apps.runtime_params.crud import override as override_crud
from platform_server.apps.runtime_params.crud.override import OverrideWrite

__all__ = ["OverrideWrite", "override_crud"]
