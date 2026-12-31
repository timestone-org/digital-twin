"""定时训练的并发配置与周期校验错误。"""

from lib.errors import AppError


class ScheduleRevisionConflict(AppError):
    """表示定时训练配置版本冲突。"""

    code = 41441
    http_status = 409


class ScheduleInvalid(AppError):
    """表示定时训练配置或周期无效。"""

    code = 41442
    http_status = 400
