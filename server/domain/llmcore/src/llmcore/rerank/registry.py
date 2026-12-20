"""提供已注册重排方言集合与按方言码查询的注册表。"""

from llmcore.rerank import dashscope, jina
from llmcore.rerank.dashscope import DIALECT_DASHSCOPE
from llmcore.rerank.jina import DIALECT_JINA
from llmcore.rerank.ports import RerankDialect

DEFAULT_RERANK_DIALECT = DIALECT_JINA  # 默认重排方言码

DIALECTS: tuple[RerankDialect, ...] = (  # 已注册的重排方言定义
    RerankDialect(
        code=DIALECT_JINA,
        path=jina.PATH,
        body_of=jina.body_of,
        scores_of=jina.scores_of,
    ),
    RerankDialect(
        code=DIALECT_DASHSCOPE,
        path=dashscope.PATH,
        body_of=dashscope.body_of,
        scores_of=dashscope.scores_of,
    ),
)

# 已注册的重排方言码
RERANK_DIALECTS: tuple[str, ...] = tuple(one.code for one in DIALECTS)


class UnknownRerankDialect(ValueError):
    """表示请求的重排方言码未在注册表中登记。"""


def dialect_of(code: str) -> RerankDialect:
    """按方言码查找重排方言定义，空串使用默认方言。

    Args: code。
    """
    wanted = code or DEFAULT_RERANK_DIALECT
    for one in DIALECTS:
        if one.code == wanted:
            return one
    raise UnknownRerankDialect(
        f"这一侧没装叫 {wanted} 的重排线形。装了的有："
        f"{'、'.join(RERANK_DIALECTS)}"
    )
