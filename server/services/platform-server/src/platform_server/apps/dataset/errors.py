"""定义台账与公式域的业务异常及对应错误码。"""

from lib.errors import AppError


class DatasetTableNotFound(AppError):
    """台账不存在或调用者无权访问。"""

    code = 41201
    http_status = 404


class DatasetColumnNotFound(AppError):
    """指定台账下不存在目标列。"""

    code = 41202
    http_status = 404


class DatasetRecordNotFound(AppError):
    """指定台账下不存在目标记录。"""

    code = 41207
    http_status = 404


class DatasetRecordAmbiguous(AppError):
    """行定位时间范围内匹配到多条候选记录。"""

    code = 41214
    http_status = 409


class DatasetRecordSlotTaken(AppError):
    """目标周期桶已被其他写入占用。"""

    code = 41208
    http_status = 409


class DatasetTableCodeTaken(AppError):
    """台账编码已被占用。"""

    code = 41203
    http_status = 409


class DatasetColumnKeyTaken(AppError):
    """同一台账下已存在同名列标识。"""

    code = 41204
    http_status = 409


class DatasetTableNotEmpty(AppError):
    """台账下仍存在数据行。"""

    code = 41205
    http_status = 409


class DatasetTableInUse(AppError):
    """其他台账的公式仍引用该台账。"""

    code = 41209
    http_status = 409


class DatasetColumnInUse(AppError):
    """仍有其他列的公式引用该列。"""

    code = 41206
    http_status = 409


class DatasetTableInvalid(AppError):
    """台账配置参数不合法。"""

    code = 41210
    http_status = 400


class DatasetColumnInvalid(AppError):
    """列配置与来源要求不匹配。"""

    code = 41211
    http_status = 400


class DatasetFormulaInvalid(AppError):
    """公式语法、引用或依赖关系不合法。"""

    code = 41212
    http_status = 400


class DatasetRecordInvalid(AppError):
    """提交的记录值不符合列定义或写入约束。"""

    code = 41213
    http_status = 400


class DatasetFormulaNotFound(AppError):
    """公式库中不存在目标公式。"""

    code = 41220
    http_status = 404


class DatasetFormulaCodeTaken(AppError):
    """公式标识已被占用。"""

    code = 41221
    http_status = 409


class DatasetFormulaInUse(AppError):
    """仍有台账列或其他公式引用该公式。"""

    code = 41222
    http_status = 409


class DatasetFormulaPresetRule(AppError):
    """操作违反预设或自建公式规则。"""

    code = 41223
    http_status = 400


class DatasetBackfillInvalid(AppError):
    """回填时间区间不合法或无可用周期桶。"""

    code = 41230
    http_status = 400


class DatasetBackfillBusy(AppError):
    """目标台账已有回填任务在执行。"""

    code = 41231
    http_status = 409


class DatasetRecomputeBusy(AppError):
    """目标台账正在执行回填或重算任务。"""

    code = 41233
    http_status = 409


class DatasetRecomputeLockLost(AppError):
    """重算任务失去并发控制权导致中断。"""

    code = 51231
    http_status = 503


class DatasetBackfillNotRunning(AppError):
    """目标台账当前没有运行中的回填任务。"""

    code = 41232
    http_status = 404


class DatasetBackfillUnreadable(AppError):
    """回填进度状态无法读取。"""

    code = 51230
    http_status = 503
