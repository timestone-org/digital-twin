"""定义大屏与绑定域的业务异常及对应错误码与 HTTP 状态码。"""

from lib.errors import AppError

LOCK_WAIT_EXPIRED = frozenset({"57014", "55P03"})  # 等待行锁超时错误码


class ProjectNotFound(AppError):
    """表示项目不存在或调用者无权访问。"""

    code = 41001
    http_status = 404


class DashboardNotFound(AppError):
    """表示大屏不存在或调用者无权访问。"""

    code = 41002
    http_status = 404


class NodeNotFound(AppError):
    """表示画布节点不存在。"""

    code = 41003
    http_status = 404


class BindingNotFound(AppError):
    """表示节点绑定不存在。"""

    code = 41004
    http_status = 404


class ClientKeyTaken(AppError):
    """表示同一大屏内节点标识键已被占用。"""

    code = 41005
    http_status = 409


class FieldKeyTaken(AppError):
    """表示节点指定字段槽位已被绑定。"""

    code = 41006
    http_status = 409


class VersionConflict(AppError):
    """表示大屏版本冲突或等待锁超时，需重新加载。"""

    code = 41007
    http_status = 409


class ProjectNotEmpty(AppError):
    """表示项目下仍存在大屏，无法直接删除。"""

    code = 41008
    http_status = 409


class LayoutInvalid(AppError):
    """表示节点树结构、模块类型或绑定槽配置不合法。"""

    code = 41010
    http_status = 400


class BindingSourceInvalid(AppError):
    """表示绑定来源类型无效或目标点位不存在。"""

    code = 41011
    http_status = 400


class ModuleTypeNotFound(AppError):
    """表示指定模块类型不存在。"""

    code = 41012
    http_status = 404


class ExportPayloadInvalid(AppError):
    """表示导入包结构不符合大屏导出规范。"""

    code = 41013
    http_status = 400


class ImportTargetMismatch(AppError):
    """表示待覆盖的目标大屏不属于当前项目。"""

    code = 41014
    http_status = 409


class TemplateNotFound(AppError):
    """表示指定模板不存在。"""

    code = 41015
    http_status = 404


class DashboardNotPublished(AppError):
    """表示公开令牌未对应任何已发布大屏。"""

    code = 41016
    http_status = 404


class ThumbnailNotFound(AppError):
    """表示指定大屏尚无缩略图。"""

    code = 41017
    http_status = 404


class ThumbnailTooLarge(AppError):
    """表示缩略图体积超出允许上限。"""

    code = 41018
    http_status = 413


class ThemeNotFound(AppError):
    """表示项目下不存在指定的自定义主题。"""

    code = 41019
    http_status = 404


class RuntimeParamUnknown(AppError):
    """表示运行时参数目录中不存在该参数项。"""

    code = 41020
    http_status = 400


class ModuleCatalogUnreadable(AppError):
    """表示模块清单缺失或损坏，无法读取。"""

    code = 51001
    http_status = 500
