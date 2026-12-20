"""汇总并导出大屏组态接口的入参与出参模型。"""

from platform_server.apps.dashboard.schemas.binding import (
    BindingCreateIn,
    BindingOut,
    BindingUpdateIn,
)
from platform_server.apps.dashboard.schemas.dashboard import (
    DashboardCreateIn,
    DashboardOut,
    DashboardSummaryOut,
    DashboardUpdateIn,
    LayoutIssueOut,
    ReplaceLayoutIn,
    ValidationReportOut,
)
from platform_server.apps.dashboard.schemas.module_type import (
    ModuleCatalogOut,
    ModuleTypeDetailOut,
    ModuleTypeOut,
)
from platform_server.apps.dashboard.schemas.node import (
    LayoutNodeIn,
    NodeCreateIn,
    NodeOut,
    NodeUpdateIn,
)
from platform_server.apps.dashboard.schemas.project import (
    ProjectCreateIn,
    ProjectOut,
    ProjectUpdateIn,
)

__all__ = [
    "BindingCreateIn",
    "BindingOut",
    "BindingUpdateIn",
    "DashboardCreateIn",
    "DashboardOut",
    "DashboardSummaryOut",
    "DashboardUpdateIn",
    "LayoutIssueOut",
    "LayoutNodeIn",
    "ModuleCatalogOut",
    "ModuleTypeDetailOut",
    "ModuleTypeOut",
    "NodeCreateIn",
    "NodeOut",
    "NodeUpdateIn",
    "ProjectCreateIn",
    "ProjectOut",
    "ProjectUpdateIn",
    "ReplaceLayoutIn",
    "ValidationReportOut",
]
