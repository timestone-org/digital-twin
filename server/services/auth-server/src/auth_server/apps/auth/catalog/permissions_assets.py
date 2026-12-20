"""定义素材与特效插件相关的权限目录条目。"""

from auth_server.apps.auth.catalog.specs import PermissionSpec


def build_asset_permissions(
    view_code: str, manage_code: str, plugin_manage_code: str
) -> tuple[PermissionSpec, ...]:
    """构造素材库分组权限清单。

    Args: view_code, manage_code, plugin_manage_code。
    """
    return (
        PermissionSpec(
            code=view_code,
            name="查看素材",
            kind="view",
            group_code="asset",
            group_label="素材库",
            sort_order=10,
            description=(
                "素材列表与详情、可上传的类型与大小上限。"
                "字节本身由边缘直接反代对象存储，不经过本码"
            ),
        ),
        PermissionSpec(
            code=manage_code,
            name="管理素材",
            kind="manage",
            group_code="asset",
            group_label="素材库",
            sort_order=20,
            description=(
                "上传与删除素材。⚠ 删除不做引用检查：一个模型可能被多张屏引用，"
                "删掉之后那些屏上会显示「取不到」"
            ),
        ),
        PermissionSpec(
            code=plugin_manage_code,
            name="管理特效插件",
            kind="admin",
            group_code="asset",
            group_label="素材库",
            sort_order=30,
            description=(
                "导入、发布、弃用、停用和删除全局三维特效插件包。"
                "⚠ 发布后的插件可被全部三维模型与公开大屏加载，属高危权限"
            ),
        ),
    )
