"""验证提交后钩子登记表的执行顺序、清空行为与错误隔离契约。"""

from typing import Any

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.db import after_commit, run_after_commit_hooks


class FakeSession:
    """提供会话扩展信息容器的轻量替身。"""

    def __init__(self) -> None:
        """初始化空的会话扩展信息容器。"""
        self.info: dict[str, Any] = {}


def as_session(fake: FakeSession) -> AsyncSession:
    """将会话替身适配为异步会话类型。Args: fake。"""
    return fake  # pyright: ignore[reportReturnType]


async def test_hooks_run_in_the_order_they_were_registered() -> None:
    """验证提交后钩子按注册顺序依次执行。"""
    session = FakeSession()
    seen: list[str] = []

    for name in ("first", "second"):
        after_commit(as_session(session), _record(seen, name))
    await run_after_commit_hooks(as_session(session))

    assert seen == ["first", "second"]


async def test_the_ledger_is_empty_after_a_run() -> None:
    """验证钩子执行完成后登记表会被清空且不重复触发。"""
    session = FakeSession()
    seen: list[str] = []
    after_commit(as_session(session), _record(seen, "once"))

    await run_after_commit_hooks(as_session(session))
    await run_after_commit_hooks(as_session(session))

    assert seen == ["once"]


async def test_a_failing_hook_neither_escapes_nor_stops_the_rest() -> None:
    """验证单个钩子抛出异常不会向外传播也不会阻断后续钩子。"""
    session = FakeSession()
    seen: list[str] = []
    after_commit(as_session(session), _boom)
    after_commit(as_session(session), _record(seen, "after"))

    await run_after_commit_hooks(as_session(session))

    assert seen == ["after"]


async def test_running_an_empty_ledger_is_a_no_op() -> None:
    """验证对空登记表执行钩子时不产生副作用。"""
    session = FakeSession()

    await run_after_commit_hooks(as_session(session))

    assert session.info == {}


def _record(seen: list[str], name: str) -> Any:
    """构造向列表追加指定名称的异步钩子。Args: seen, name。"""

    async def hook() -> None:
        """记录当前钩子名称。"""
        seen.append(name)

    return hook


async def _boom() -> None:
    """模拟执行失败并抛出异常的钩子。"""
    raise RuntimeError("通知发不出去")


@pytest.mark.parametrize("count", [1, 3])
async def test_every_registered_hook_runs(count: int) -> None:
    """验证所有已注册的钩子均会被执行。Args: count。"""
    session = FakeSession()
    seen: list[str] = []
    for index in range(count):
        after_commit(as_session(session), _record(seen, str(index)))

    await run_after_commit_hooks(as_session(session))

    assert len(seen) == count


async def test_a_failing_hook_is_logged_with_its_name_and_error(
    caplog: pytest.LogCaptureFixture,
) -> None:
    """验证钩子失败时会记录钩子名称及异常详情。Args: caplog。"""
    session = FakeSession()
    after_commit(as_session(session), _boom)

    with caplog.at_level("WARNING"):
        await run_after_commit_hooks(as_session(session))

    payloads = [getattr(one, "payload", {}) for one in caplog.records]
    event = "after_commit_hook_failed"
    failed = next(one for one in payloads if one.get("event") == event)
    assert failed["hook"] == "_boom"
    assert failed["error"]["type"] == "RuntimeError"
    assert "stack" in failed["error"]
