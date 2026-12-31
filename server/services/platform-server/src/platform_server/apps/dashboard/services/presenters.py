"""提供大屏领域模型到对外响应模型的转换函数。"""

from collections.abc import Sequence

from platform_server.apps.dashboard.models import (
    Dashboard,
    DashboardBinding,
    DashboardNode,
    DashboardProject,
)
from platform_server.apps.dashboard.schemas import (
    BindingOut,
    DashboardOut,
    DashboardSummaryOut,
    NodeOut,
    ProjectOut,
)


def to_binding_out(binding: DashboardBinding) -> BindingOut:
    """将绑定记录转换为对外响应模型。

    Args: binding。
    """
    return BindingOut.model_validate(binding)


def to_node_out(
    node: DashboardNode, *, bindings: Sequence[DashboardBinding]
) -> NodeOut:
    """将节点记录及其绑定列表转换为对外响应模型。

    Args: node, bindings。
    """
    return NodeOut(
        id=node.id,
        dashboard_id=node.dashboard_id,
        parent_id=node.parent_id,
        client_key=node.client_key,
        module_type=node.module_type,
        x_px=node.x_px,
        y_px=node.y_px,
        width_px=node.width_px,
        height_px=node.height_px,
        z_index=node.z_index,
        is_visible=node.is_visible,
        config_json=node.config_json,
        created_at=node.created_at,
        updated_at=node.updated_at,
        bindings=[to_binding_out(item) for item in bindings],
    )


def to_project_out(
    project: DashboardProject, *, dashboard_count: int
) -> ProjectOut:
    """将项目记录及其大屏数量转换为对外响应模型。

    Args: project, dashboard_count。
    """
    return ProjectOut(
        id=project.id,
        name=project.name,
        description=project.description,
        theme_json=project.theme_json,
        brand_json=project.brand_json,
        dashboard_count=dashboard_count,
        created_at=project.created_at,
        updated_at=project.updated_at,
    )


def to_dashboard_summary_out(
    dashboard: Dashboard, *, node_count: int, has_thumbnail: bool
) -> DashboardSummaryOut:
    """将大屏记录转换为列表摘要响应模型。

    Args: dashboard, node_count, has_thumbnail。
    """
    return DashboardSummaryOut(
        id=dashboard.id,
        project_id=dashboard.project_id,
        name=dashboard.name,
        description=dashboard.description,
        design_width=dashboard.design_width,
        design_height=dashboard.design_height,
        row_version=dashboard.row_version,
        schema_version=dashboard.schema_version,
        is_public=dashboard.is_public,
        node_count=node_count,
        has_thumbnail=has_thumbnail,
        created_at=dashboard.created_at,
        updated_at=dashboard.updated_at,
    )


def to_dashboard_out(
    dashboard: Dashboard, *, nodes: Sequence[NodeOut]
) -> DashboardOut:
    """将大屏记录及其节点列表转换为完整详情响应模型。

    Args: dashboard, nodes。
    """
    return DashboardOut(
        id=dashboard.id,
        project_id=dashboard.project_id,
        name=dashboard.name,
        description=dashboard.description,
        design_width=dashboard.design_width,
        design_height=dashboard.design_height,
        row_version=dashboard.row_version,
        schema_version=dashboard.schema_version,
        is_public=dashboard.is_public,
        node_count=len(nodes),
        created_at=dashboard.created_at,
        updated_at=dashboard.updated_at,
        theme_json=dashboard.theme_json,
        chrome_json=dashboard.chrome_json,
        nodes=list(nodes),
    )
