"""运行参数领域异常定义。"""

from lib.errors import AppError


class RuntimeParamUnknown(AppError):
    """请求的运行参数分组或参数键不存在。"""

    code = 41020
    http_status = 400
