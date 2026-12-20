"""定义公式函数名与参数元数契约（docs/DATASET_DESIGN.md §5.3）。"""

SCALAR_FUNCS: dict[str, tuple[int, int | None]] = {  # 标量函数元数范围
    "ABS": (1, 1),
    "ROUND": (1, 2),
    "CEIL": (1, 1),
    "FLOOR": (1, 1),
    "TRUNC": (1, 1),
    "SQRT": (1, 1),
    "POW": (2, 2),
    "SIGN": (1, 1),
    "MOD": (2, 2),
    "CLAMP": (3, 3),
    "HYPOT": (2, 2),
    "LN": (1, 1),
    "LOG10": (1, 1),
    "LOG2": (1, 1),
    "LOG": (1, 2),
    "EXP": (1, 1),
    "SIN": (1, 1),
    "COS": (1, 1),
    "TAN": (1, 1),
    "ASIN": (1, 1),
    "ACOS": (1, 1),
    "ATAN": (1, 1),
    "ATAN2": (2, 2),
    "SINH": (1, 1),
    "COSH": (1, 1),
    "TANH": (1, 1),
    "DEGREES": (1, 1),
    "RADIANS": (1, 1),
    "PI": (0, 0),
    "E": (0, 0),
    "MIN": (1, None),
    "MAX": (1, None),
    "SUM": (1, None),
    "AVG": (1, None),
    "MEDIAN": (1, None),
    "STDEV": (1, None),
    "VAR": (1, None),
    "VARP": (1, None),
    "COALESCE": (1, None),
    "NOT": (1, 1),
    "ISBLANK": (1, 1),
    "IF": (3, 3),
    "IFS": (3, None),
    "AND": (2, None),
    "OR": (2, None),
}

WINDOW_FUNCS: tuple[str, ...] = (  # 时间窗聚合函数名
    "SUM_OVER",
    "SUM_COMPLETE_OVER",
    "AVG_OVER",
    "MIN_OVER",
    "MAX_OVER",
    "COUNT_OVER",
    "FIRST_OVER",
    "LAST_OVER",
    "ALL_ZERO_OVER",
)

ALL_FUNCS: tuple[str, ...] = (  # 整列聚合函数名
    "MIN_ALL",
    "MAX_ALL",
    "AVG_ALL",
    "SUM_ALL",
    "COUNT_ALL",
)

PREDICT_FUNC = "PREDICT"  # 模型预测函数名

PREV_FUNC = "PREV"  # 跨行前值函数名
MAX_PREV_N = 100  # 跨行前值最大回溯步数
MAX_PREDICT_ARGS = 33  # 模型预测调用最大实参数

FIXED_ARITY: dict[str, tuple[int, int]] = {  # 非标量函数固定元数
    PREV_FUNC: (1, 2),
    PREDICT_FUNC: (2, MAX_PREDICT_ARGS),
    **dict.fromkeys(WINDOW_FUNCS, (2, 2)),
    **dict.fromkeys(ALL_FUNCS, (1, 1)),
    "SUM_COMPLETE_OVER": (3, 3),
}


def all_function_names() -> frozenset[str]:
    """返回引擎支持的全部函数名集合。"""
    return frozenset(SCALAR_FUNCS) | frozenset(FIXED_ARITY)
