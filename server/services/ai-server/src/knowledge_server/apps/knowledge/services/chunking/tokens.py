"""提供文本 token 数量的估算能力。"""

_LATIN_PER_TOKEN = 4  # 非汉字字符折算比例
_CJK_FIRST = "一"  # 汉字编码区间起始字符
_CJK_LAST = "鿿"  # 汉字编码区间结束字符


def estimated(text: str) -> int:
    """估算给定文本的 token 数量。

    Args: text。
    """
    cjk = sum(1 for one in text if _CJK_FIRST <= one <= _CJK_LAST)
    rest = len(text) - cjk
    return cjk + (rest + _LATIN_PER_TOKEN - 1) // _LATIN_PER_TOKEN
