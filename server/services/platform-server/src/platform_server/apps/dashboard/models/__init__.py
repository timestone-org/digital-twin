"""聚合导出大屏组态模块的全部数据表模型。"""

from platform_server.apps.dashboard.models.base import Base
from platform_server.apps.dashboard.models.binding import DashboardBinding
from platform_server.apps.dashboard.models.dashboard import Dashboard
from platform_server.apps.dashboard.models.edit_receipt import EditReceipt
from platform_server.apps.dashboard.models.node import DashboardNode
from platform_server.apps.dashboard.models.project import DashboardProject
from platform_server.apps.dashboard.models.snapshot import DashboardSnapshot
from platform_server.apps.dashboard.models.template import DashboardTemplate
from platform_server.apps.dashboard.models.thumbnail import DashboardThumbnail

__all__ = [
    "Base",
    "Dashboard",
    "DashboardBinding",
    "DashboardNode",
    "DashboardProject",
    "DashboardSnapshot",
    "DashboardTemplate",
    "DashboardThumbnail",
    "EditReceipt",
]
