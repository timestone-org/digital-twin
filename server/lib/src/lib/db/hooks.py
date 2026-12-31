"""提供事务提交后的副作用回调登记与执行能力。"""

from collections.abc import Awaitable, Callable
from typing import cast

from sqlalchemy.ext.asyncio import AsyncSession

from lib.logging.logger import get_logger

_logger = get_logger("lib.db")

_HOOKS_KEY = "after_commit_hooks"  # 会话回调列表键名

AfterCommitHook = Callable[[], Awaitable[None]]  # 提交后异步回调类型


def after_commit(session: AsyncSession, hook: AfterCommitHook) -> None:
    """为当前会话登记事务提交成功后执行的回调。

    Args: session, hook。
    """
    hooks = cast(
        "list[AfterCommitHook]", session.info.setdefault(_HOOKS_KEY, [])
    )
    hooks.append(hook)


async def run_after_commit_hooks(session: AsyncSession) -> None:
    """执行并清空当前会话登记的提交后回调，单条失败不影响后续执行。

    Args: session。
    """
    hooks = cast("list[AfterCommitHook]", session.info.pop(_HOOKS_KEY, []))
    for hook in hooks:
        try:
            await hook()
        except Exception as error:
            _logger.warning(
                "after_commit_hook_failed",
                "提交后副作用未执行完",
                hook=getattr(hook, "__qualname__", type(hook).__name__),
                error=error,
            )
