"""验证采集服务启停钩子顺序及领导权绑定契约。

顺序要求见 runtime-resilience §8 与 CONTEXT.md §4。
"""

from collector_server.app import hooks_of
from collector_server.container import build_container
from collector_server.settings import Settings


def _names_by_shutdown(settings: Settings) -> list[str]:
    """返回按关停顺序排列的钩子名称列表。

    Args: settings。
    """
    hooks = hooks_of(build_container(settings))
    ordered = sorted(hooks, key=lambda hook: hook.shutdown_order)
    return [hook.name for hook in ordered if hook.shutdown is not None]


def _names_by_startup(settings: Settings) -> list[str]:
    """返回按启动顺序排列的钩子名称列表。

    Args: settings。
    """
    hooks = hooks_of(build_container(settings))
    ordered = sorted(hooks, key=lambda hook: hook.startup_order)
    return [hook.name for hook in ordered if hook.startup is not None]


def test_shutdown_runs_in_the_declared_order(settings: Settings) -> None:
    """验证关停钩子按声明顺序执行。

    Args: settings。
    """
    assert _names_by_shutdown(settings) == [
        "command_bus",
        "plan_notifications",
        "supervisor",
        "snapshot_sink",
        "archive_buffer",
        "archive_writer",
        "database",
        "redis",
    ]


def test_shutdown_is_not_the_reverse_of_startup(settings: Settings) -> None:
    """验证关停顺序并非启动顺序的简单逆序。

    Args: settings。
    """
    started = _names_by_startup(settings)
    stopped = _names_by_shutdown(settings)
    assert stopped != list(reversed(started))


def test_the_sink_outlives_the_sessions(settings: Settings) -> None:
    """验证快照汇在会话之后关闭。

    Args: settings。
    """
    stopped = _names_by_shutdown(settings)
    assert stopped.index("supervisor") < stopped.index("snapshot_sink")


def test_new_work_stops_before_anything_is_torn_down(
    settings: Settings,
) -> None:
    """验证命令总线最先停止接收新任务。

    Args: settings。
    """
    stopped = _names_by_shutdown(settings)
    assert stopped[0] == "command_bus"


def test_connections_close_last(settings: Settings) -> None:
    """验证数据库与 Redis 连接在最后关闭。

    Args: settings。
    """
    stopped = _names_by_shutdown(settings)
    assert stopped[-2:] == ["database", "redis"]


def test_the_archive_writer_outlives_both_buffers(settings: Settings) -> None:
    """验证归档写入器在归档缓冲之后关闭。

    Args: settings。
    """
    stopped = _names_by_shutdown(settings)
    assert stopped.index("archive_buffer") < stopped.index("archive_writer")


def test_the_archive_buffer_outlives_the_sessions(settings: Settings) -> None:
    """验证归档缓冲在会话之后关闭。

    Args: settings。
    """
    stopped = _names_by_shutdown(settings)
    assert stopped.index("supervisor") < stopped.index("archive_buffer")


def test_the_archive_buffer_starts_before_the_sessions_produce_values(
    settings: Settings,
) -> None:
    """验证归档缓冲在会话启动前就绪。

    Args: settings。
    """
    started = _names_by_startup(settings)
    assert started.index("archive_buffer") < started.index("supervisor")


def test_the_sink_starts_before_the_sessions_produce_values(
    settings: Settings,
) -> None:
    """验证快照汇在会话启动前就绪。

    Args: settings。
    """
    started = _names_by_startup(settings)
    assert started.index("snapshot_sink") < started.index("supervisor")


def test_selfcheck_runs_first(settings: Settings) -> None:
    """验证启动自检钩子最先执行。

    Args: settings。
    """
    assert _names_by_startup(settings)[0] == "startup_selfcheck"


def test_archive_writer_binds_supervisor_leadership(
    settings: Settings,
) -> None:
    """验证归档写入器绑定监督器的领导权判断。

    Args: settings。
    """
    container = build_container(settings)
    assert container.writer._leadership is container.supervisor
