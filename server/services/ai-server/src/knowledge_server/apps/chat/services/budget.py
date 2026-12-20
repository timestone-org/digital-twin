"""根据模型上下文窗口估算工具产出、召回正文、历史回放与总上下文的字符预算。"""

RESERVED_TOKENS = 3000  # 固定前缀、历史与答复的预留 token 数
CHARS_PER_TOKEN = 1.2  # 估算字符预算使用的字符与 token 比例
MIN_RESULT_CHARS = 600  # 单次工具产出的最小字符预算
MIN_HISTORY_CHARS = 800  # 历史对话回放的最小字符预算
ANSWER_TOKENS = 800  # 预留给模型生成答复的 token 数


def result_chars(context_tokens: int, ceiling: int) -> int:
    """计算单次工具产出允许的最大字符数。

    Args: context_tokens, ceiling。
    """
    if context_tokens <= 0:
        return ceiling
    afforded = int((context_tokens - RESERVED_TOKENS) * CHARS_PER_TOKEN)
    return max(MIN_RESULT_CHARS, min(ceiling, afforded))


def snippet_chars(budget: int, limit: int, ceiling: int) -> int:
    """计算单条召回正文允许的最大字符数。

    Args: budget, limit, ceiling。
    """
    if budget <= 0 or limit <= 0:
        return ceiling
    return max(1, min(ceiling, int(budget * 0.9) // limit))


def history_chars(context_tokens: int, result_budget: int) -> int:
    """计算历史回放允许占用的最大字符数。

    Args: context_tokens, result_budget。
    """
    if context_tokens <= 0:
        return 0
    afforded = int(
        (context_tokens - RESERVED_TOKENS) * CHARS_PER_TOKEN - result_budget
    )
    return max(MIN_HISTORY_CHARS, afforded)


def context_chars(context_tokens: int) -> int:
    """计算整段模型上下文允许占用的最大字符数。

    Args: context_tokens。
    """
    if context_tokens <= 0:
        return 0
    return max(
        MIN_RESULT_CHARS,
        int((context_tokens - ANSWER_TOKENS) * CHARS_PER_TOKEN),
    )
