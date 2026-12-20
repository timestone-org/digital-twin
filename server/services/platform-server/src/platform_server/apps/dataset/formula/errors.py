"""定义公式领域使用的业务异常与预取缺失异常。"""


class FormulaError(ValueError):
    """表示公式语法非法或求值失败的业务异常。"""


class ExternalsNotPrefetched(RuntimeError):
    """表示调用方未预取公式求值所需的外部依赖键。"""
