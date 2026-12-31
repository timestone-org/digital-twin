"""将回合递归步数超限错误转换为领域错误。"""

from collections.abc import Generator
from contextlib import contextmanager

from langgraph.errors import GraphRecursionError

from llmcore.errors import TurnStepLimitReached

# 步数超限提示文案
STEP_LIMIT_MESSAGE = "这一轮的步骤太多，已停下，请把问题拆小一点再试"


@contextmanager
def step_ceiling() -> Generator[None]:
    """在超出回合步数上限时抛出 `TurnStepLimitReached`。"""
    try:
        yield
    except GraphRecursionError as error:
        raise TurnStepLimitReached(STEP_LIMIT_MESSAGE) from error
