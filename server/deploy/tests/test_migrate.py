"""部署迁移的顺序、互斥、超时与失败关闭契约。"""

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.exc import OperationalError

from deploy import migrate


def make_settings(**overrides: object) -> migrate.RunnerSettings:
    """构造测试用迁移运行配置。Args: overrides。"""
    values: dict[str, object] = {
        "postgres_host": "database.test",
        "postgres_user": "owner",
        "postgres_password": SecretStr("test-only-password"),
        "postgres_db": "digitaltwin_test",
        "database_wait_timeout_s": 0.05,
        "command_timeout_s": 0.05,
    }
    values.update(overrides)
    return migrate.RunnerSettings.model_validate(values)


def test_default_plan_keeps_eight_independent_chains_and_two_seeds() -> None:
    """验证默认迁移计划包含八条迁移链和两项种子命令。"""
    plan = migrate.build_commands(migrate.SERVICES, Path("/deployment"))
    assert [(item.service, item.argv[1:]) for item in plan] == [
        ("auth-server", ("-m", "alembic", "upgrade", "head")),
        ("auth-server", ("-m", "scripts.seed")),
        ("platform-server", ("-m", "alembic", "upgrade", "head")),
        ("platform-server", ("-m", "scripts.seed")),
        ("opcua-server", ("-m", "alembic", "upgrade", "head")),
        ("collector-server", ("-m", "alembic", "upgrade", "head")),
        ("realtime-hub", ("-m", "alembic", "upgrade", "head")),
        ("ai-server/assistant", ("-m", "alembic", "upgrade", "head")),
        ("ai-server/knowledge", ("-m", "alembic", "upgrade", "head")),
        ("hierarchy-server", ("-m", "alembic", "upgrade", "head")),
    ]
    assert plan[0].cwd == Path("/deployment/services/auth-server")
    assert plan[2].cwd == Path("/deployment/services/platform-server")
    assert plan[7].cwd == Path("/deployment/services/ai-server/assistant")
    assert plan[8].cwd == Path("/deployment/services/ai-server/knowledge")


def test_selected_services_are_deduplicated_and_keep_declared_order() -> None:
    """验证指定服务选择会去重并保持声明顺序。"""
    assert migrate.select_services(
        ["ai-server/knowledge", "auth-server", "ai-server/knowledge"]
    ) == ("auth-server", "ai-server/knowledge")


def test_ai_service_expands_both_chains_without_duplicates() -> None:
    """验证 AI 服务选择会无重复展开两条子迁移链。"""
    assert migrate.select_services(
        ["ai-server/knowledge", "ai-server", "auth-server"]
    ) == ("auth-server", "ai-server/assistant", "ai-server/knowledge")


@pytest.mark.parametrize(
    ("assistant_enabled", "knowledge_enabled", "remaining"),
    [
        (True, False, "ai-server/assistant"),
        (False, True, "ai-server/knowledge"),
    ],
)
def test_default_plan_runs_only_the_enabled_ai_chain(
    monkeypatch: pytest.MonkeyPatch,
    assistant_enabled: bool,
    knowledge_enabled: bool,
    remaining: str,
) -> None:
    """验证默认计划仅包含已启用的 AI 迁移链。

    Args: monkeypatch, assistant_enabled, knowledge_enabled, remaining。
    """
    monkeypatch.setenv("AI_ASSISTANT_ENABLED", str(assistant_enabled))
    monkeypatch.setenv("AI_KNOWLEDGE_ENABLED", str(knowledge_enabled))
    settings = make_settings()
    enabled = migrate.select_services(None, settings=settings)
    assert {service for service in enabled if service in migrate.AI_CHAINS} == {
        remaining
    }
    assert migrate.select_services(["ai-server"], settings=settings) == (
        remaining,
    )


def test_explicit_chain_can_be_migrated_ahead_of_enabling_it() -> None:
    """验证显式指定的未启用 AI 迁移链仍可执行。"""
    settings = make_settings(knowledge_enabled=False)
    assert migrate.select_services(
        ["ai-server/knowledge"], settings=settings
    ) == ("ai-server/knowledge",)


def test_legacy_flags_only_select_the_corresponding_ai_chain() -> None:
    """验证历史兼容参数仅选择对应的 AI 迁移链。"""
    assert migrate.select_services(
        ["ai-assistant", "ai-server/assistant", "knowledge-server"]
    ) == ("ai-server/assistant", "ai-server/knowledge")


def test_skip_ai_omits_both_chains_and_rejects_conflicting_selection() -> None:
    """验证跳过 AI 参数会省略两条链并拒绝冲突选择。"""
    assert migrate.select_services(None, skip_ai=True) == tuple(
        one for one in migrate.SERVICES if one not in migrate.AI_CHAINS
    )
    with pytest.raises(migrate.DeploymentFailed, match="--skip-ai"):
        migrate.select_services(["ai-server"], skip_ai=True)


def test_unknown_service_is_rejected_before_execution() -> None:
    """验证未知服务名在执行前被拒绝。"""
    with pytest.raises(migrate.DeploymentFailed, match="未知服务"):
        migrate.select_services(["../../credentials"])


def test_child_database_credentials_match_lock_session() -> None:
    """验证子进程数据库凭据与持锁会话保持一致。"""
    settings = make_settings()
    environment = migrate.build_environment(
        "platform-server",
        settings,
        {
            "PLATFORM_POSTGRES_USER": "wrong-runtime-user",
            "PLATFORM_POSTGRES_HOST": "wrong-database.test",
            "AUTH_EDGE_SIGNING_SECRET": "test-edge-signing",
            "AUTH_EDGE_SERVICE_KEY": "test-service-key",
            "REDIS_HOST": "redis.test",
            "ACSOURCE_HOST": "ems.test",
            "ACSOURCE_DB": "ems",
            "OSS_ENDPOINT": "http://objects.test",
            "COLLECT_CREDENTIAL_SECRET": "test-credential-key",
            "KNOWLEDGE_MODEL_API_KEY": "other-service-secret",
        },
    )
    assert environment["PLATFORM_POSTGRES_HOST"] == "database.test"
    assert environment["PLATFORM_POSTGRES_USER"] == "owner"
    assert environment["PLATFORM_POSTGRES_PASSWORD"] == "test-only-password"
    assert environment["PLATFORM_EDGE_SIGNING_SECRET"] == "test-edge-signing"
    assert environment["PLATFORM_SQLSERVER_DATABASE"] == "ems"
    assert environment["PLATFORM_OBJECTSTORE_ENDPOINT"] == "http://objects.test"
    assert "KNOWLEDGE_MODEL_API_KEY" not in environment


@pytest.mark.parametrize(
    "name",
    [
        "LLM_PROVIDER_SECRET",
        "PLATFORM_LLM_PROVIDER_SECRET",
        "AI_LLM_PROVIDER_SECRET",
    ],
)
@pytest.mark.parametrize("value", ["", "synthetic-migration-key"])
def test_platform_migration_never_inherits_model_secrets(
    name: str, value: str
) -> None:
    """验证平台迁移环境变量不会继承模型密钥。Args: name, value。"""
    environment = migrate.build_environment(
        "platform-server", make_settings(), {name: value}
    )
    assert "PLATFORM_LLM_PROVIDER_SECRET" not in environment


@pytest.mark.asyncio
async def test_migration_failure_stops_before_seed_and_later_services(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证迁移失败会阻断后续种子与其余服务执行。Args: monkeypatch。"""
    process = AsyncMock(return_value=2)
    connection = AsyncMock()
    monkeypatch.setattr(migrate, "run_command", process)
    commands = migrate.build_commands(
        ("auth-server", "platform-server"), Path("/deployment")
    )
    with pytest.raises(migrate.DeploymentFailed, match="auth-server"):
        await migrate.run_commands(commands, make_settings(), connection)
    assert process.await_count == 1


@pytest.mark.asyncio
async def test_success_runs_seeds_after_their_own_migrations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证迁移成功后按顺序执行对应种子命令。Args: monkeypatch。"""
    process = AsyncMock(return_value=0)
    monkeypatch.setattr(migrate, "run_command", process)
    commands = migrate.build_commands(("auth-server",), Path("/deployment"))
    await migrate.run_commands(commands, make_settings(), AsyncMock())
    assert [call.args[0].argv[1:] for call in process.await_args_list] == [
        ("-m", "alembic", "upgrade", "head"),
        ("-m", "scripts.seed"),
    ]


@pytest.mark.asyncio
async def test_concurrent_deployment_is_rejected_without_running_commands(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证并发部署未获锁时拒绝执行任何命令。Args: monkeypatch。"""
    connection = AsyncMock()
    connection.scalar.return_value = False
    process = AsyncMock()
    monkeypatch.setattr(migrate, "run_commands", process)
    with pytest.raises(migrate.DeploymentFailed, match="其他迁移作业"):
        await migrate.run_locked((), make_settings(), connection)
    process.assert_not_awaited()


@pytest.mark.asyncio
async def test_session_lock_is_released_after_failed_command(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证命令失败后仍会释放会话锁。Args: monkeypatch。"""
    connection = AsyncMock()
    connection.scalar.return_value = True
    monkeypatch.setattr(
        migrate,
        "run_commands",
        AsyncMock(side_effect=migrate.DeploymentFailed("test failure")),
    )
    with pytest.raises(migrate.DeploymentFailed, match="test failure"):
        await migrate.run_locked((), make_settings(), connection)
    assert "pg_advisory_unlock" in str(
        connection.scalar.await_args_list[-1].args[0]
    )


@pytest.mark.asyncio
async def test_database_readiness_checks_authenticated_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据库就绪检查执行认证连接探测。Args: monkeypatch。"""
    connection = AsyncMock()
    engine = AsyncMock()
    engine.connect = AsyncMock(return_value=connection)
    monkeypatch.setattr(
        migrate, "create_async_engine", lambda *_a, **_k: engine
    )
    async with migrate.connect_database(make_settings()) as actual:
        assert actual is connection
        assert "SELECT 1" in str(connection.execute.await_args.args[0])
    connection.close.assert_awaited_once()
    engine.dispose.assert_awaited_once()


@pytest.mark.asyncio
async def test_database_wait_is_bounded_and_does_not_expose_credentials(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证数据库等待超时受限且报错不泄漏凭据。Args: monkeypatch。"""
    engine = AsyncMock()
    engine.connect = AsyncMock(
        side_effect=OperationalError(
            "test", {}, RuntimeError("test-only-password")
        )
    )
    monkeypatch.setattr(
        migrate, "create_async_engine", lambda *_a, **_k: engine
    )
    with pytest.raises(migrate.DeploymentFailed, match="数据库未就绪") as error:
        async with migrate.connect_database(make_settings()):
            pytest.fail("unavailable database must not run migrations")
    assert "test-only-password" not in str(error.value)
    engine.dispose.assert_awaited_once()


@pytest.mark.asyncio
async def test_command_timeout_terminates_the_child(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证命令超时后终止运行中的子进程。Args: monkeypatch。"""
    process = AsyncMock()
    process.returncode = None
    process.terminate = lambda: None
    process.kill = lambda: None
    started = asyncio.Event()

    async def wait() -> int:
        """标记进程已启动并保持等待。"""
        started.set()
        await asyncio.Event().wait()
        return 0

    process.wait.side_effect = wait
    stop = AsyncMock()
    monkeypatch.setattr(
        migrate.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=process),
    )
    monkeypatch.setattr(migrate, "stop_process", stop)
    command = migrate.build_commands(("auth-server",), Path("/deployment"))[0]
    with pytest.raises(migrate.DeploymentFailed, match="超时"):
        await migrate.run_command(command, make_settings(), AsyncMock())
    assert started.is_set()
    stop.assert_awaited_once()


@pytest.mark.asyncio
async def test_lost_lock_connection_stops_running_child(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证持锁连接丢失后终止运行中的子进程。Args: monkeypatch。"""
    process = AsyncMock()
    process.returncode = None

    async def wait() -> int:
        """保持等待模拟长期运行子进程。"""
        await asyncio.Event().wait()
        return 0

    process.wait.side_effect = wait
    connection = AsyncMock()
    connection.execute.side_effect = OperationalError(
        "test", {}, RuntimeError()
    )
    stop = AsyncMock()
    monkeypatch.setattr(
        migrate.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=process),
    )
    monkeypatch.setattr(migrate, "stop_process", stop)
    command = migrate.build_commands(("auth-server",), Path("/deployment"))[0]
    with pytest.raises(migrate.DeploymentFailed, match="迁移锁连接已丢失"):
        await migrate.run_command(
            command, make_settings(command_timeout_s=2), connection
        )
    stop.assert_awaited_once()


@pytest.mark.asyncio
async def test_cancelled_command_stops_child_before_returning(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证命令任务被取消前先终止子进程。Args: monkeypatch。"""
    process = AsyncMock()
    process.returncode = None
    started = asyncio.Event()

    async def wait() -> int:
        """标记进程已启动并保持等待。"""
        started.set()
        await asyncio.Event().wait()
        return 0

    process.wait.side_effect = wait
    stop = AsyncMock()
    monkeypatch.setattr(
        migrate.asyncio,
        "create_subprocess_exec",
        AsyncMock(return_value=process),
    )
    monkeypatch.setattr(migrate, "stop_process", stop)
    command = migrate.build_commands(("auth-server",), Path("/deployment"))[0]
    task = asyncio.create_task(
        migrate.run_command(
            command, make_settings(command_timeout_s=2), AsyncMock()
        )
    )
    await started.wait()
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task
    stop.assert_awaited_once()


@pytest.mark.parametrize(
    "field", ["database_wait_timeout_s", "command_timeout_s"]
)
def test_zero_timeout_is_rejected(field: str) -> None:
    """验证零超时预算配置被拒绝。Args: field。"""
    with pytest.raises(ValidationError):
        make_settings(**{field: 0})


@pytest.mark.parametrize(
    "field", ["database_wait_timeout_s", "command_timeout_s"]
)
@pytest.mark.parametrize("value", [float("inf"), float("-inf"), float("nan")])
def test_nonfinite_timeout_is_rejected(field: str, value: float) -> None:
    """验证非有限数值超时配置被拒绝。Args: field, value。"""
    with pytest.raises(ValidationError):
        make_settings(**{field: value})


def test_null_environment_cannot_replace_migration_password(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证空占位环境变量不能替代迁移密码。Args: monkeypatch。"""
    for key, value in (
        ("POSTGRES_HOST", "database.test"),
        ("POSTGRES_USER", "owner"),
        ("POSTGRES_PASSWORD", "null"),
        ("POSTGRES_DB", "digitaltwin_test"),
    ):
        monkeypatch.setenv(key, value)
    with pytest.raises(ValidationError):
        migrate.RunnerSettings()


@pytest.mark.asyncio
async def test_invalidated_lock_session_cannot_reconnect_and_continue() -> None:
    """验证已失效的锁会话直接失败且不重试查询。"""
    connection = AsyncMock()
    connection.invalidated = True
    with pytest.raises(migrate.DeploymentFailed, match="迁移锁连接已丢失"):
        await migrate.check_connection(connection)
    connection.execute.assert_not_awaited()


@pytest.mark.asyncio
async def test_process_ignoring_termination_is_killed() -> None:
    """验证忽略终止信号的子进程会被强制杀死。"""
    process = AsyncMock()
    process.returncode = None
    process.terminate = Mock()
    process.kill = Mock()
    process.wait.side_effect = [TimeoutError, 0]
    await migrate.stop_process(process)
    process.terminate.assert_called_once()
    process.kill.assert_called_once()


@pytest.mark.asyncio
async def test_finished_process_is_not_terminated() -> None:
    """验证已结束的子进程不会再收到终止信号。"""
    process = AsyncMock()
    process.returncode = 0
    process.terminate = Mock()
    await migrate.stop_process(process)
    process.terminate.assert_not_called()


@pytest.mark.asyncio
async def test_cancelled_spawn_recovers_and_stops_created_child(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证启动阶段被取消时仍能收回并终止新创建子进程。Args: monkeypatch。"""
    started, release = asyncio.Event(), asyncio.Event()
    process = AsyncMock()

    async def create(*_args: object, **_kwargs: object) -> AsyncMock:
        """延迟返回模拟子进程以触发取消竞态。Args: _args, _kwargs。"""
        started.set()
        await release.wait()
        return process

    stop = AsyncMock()
    monkeypatch.setattr(migrate.asyncio, "create_subprocess_exec", create)
    monkeypatch.setattr(migrate, "stop_process", stop)
    command = migrate.build_commands(("auth-server",), Path("/deployment"))[0]
    task = asyncio.create_task(
        migrate.start_process(command, make_settings(), {})
    )
    await started.wait()
    task.cancel()
    release.set()
    with pytest.raises(asyncio.CancelledError):
        await task
    stop.assert_awaited_once_with(process)


@pytest.mark.asyncio
async def test_readiness_failure_closes_partial_connection(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证就绪探测失败时关闭已建立的部分连接。Args: monkeypatch。"""
    connection = AsyncMock()
    connection.execute.side_effect = OperationalError(
        "test", {}, RuntimeError()
    )
    engine = AsyncMock()
    engine.connect = AsyncMock(return_value=connection)
    monkeypatch.setattr(
        migrate, "create_async_engine", lambda *_a, **_k: engine
    )
    with pytest.raises(migrate.DeploymentFailed, match="数据库未就绪"):
        async with migrate.connect_database(make_settings()):
            pytest.fail("failed authenticated query must block migration")
    connection.close.assert_awaited_once()


@pytest.mark.parametrize("return_code", [0, 2], ids=["complete", "failed"])
def test_cli_runs_selected_owner_and_stops_on_failure(
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    return_code: int,
) -> None:
    """验证命令行按指定服务执行并在失败时退出且不泄漏密码。

    Args: monkeypatch, capsys, return_code。
    """
    for key, value in (
        ("POSTGRES_HOST", "database.test"),
        ("POSTGRES_USER", "owner"),
        ("POSTGRES_PASSWORD", "test-only-password"),
        ("POSTGRES_DB", "digitaltwin_test"),
        ("MIGRATION_DATABASE_WAIT_TIMEOUT_S", "0.05"),
        ("MIGRATION_COMMAND_TIMEOUT_S", "0.05"),
    ):
        monkeypatch.setenv(key, value)
    monkeypatch.setattr(
        migrate.sys, "argv", ["migrate.py", "--service", "auth-server"]
    )
    connection = AsyncMock()
    connection.scalar.return_value = True
    engine = AsyncMock()
    engine.connect = AsyncMock(return_value=connection)
    process = AsyncMock()
    process.wait.return_value = return_code
    create = AsyncMock(return_value=process)
    monkeypatch.setattr(
        migrate, "create_async_engine", lambda *_a, **_k: engine
    )
    monkeypatch.setattr(migrate.asyncio, "create_subprocess_exec", create)
    if return_code:
        with pytest.raises(SystemExit, match="1"):
            migrate.main()
        assert create.await_count == 1
    else:
        migrate.main()
        assert [call.args[1:] for call in create.await_args_list] == [
            ("-m", "alembic", "upgrade", "head"),
            ("-m", "scripts.seed"),
        ]
    output = capsys.readouterr()
    assert "test-only-password" not in output.out + output.err


@pytest.mark.asyncio
async def test_unavailable_unlock_does_not_replace_original_failure(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证解锁失败不会覆盖原有部署异常。Args: monkeypatch。"""
    connection = AsyncMock()
    connection.scalar.side_effect = [
        True,
        OperationalError("test", {}, RuntimeError()),
    ]
    monkeypatch.setattr(
        migrate,
        "run_commands",
        AsyncMock(side_effect=migrate.DeploymentFailed("original failure")),
    )
    with pytest.raises(migrate.DeploymentFailed, match="original failure"):
        await migrate.run_locked((), make_settings(), connection)


def test_every_alembic_env_commits_schema_bootstrap_before_configure() -> None:
    """验证各服务迁移环境在配置前完成模式创建与提交。"""
    services_root = Path(__file__).resolve().parents[2] / "services"
    env_files = sorted(services_root.glob("**/migrations/env.py"))
    assert len(env_files) == len(migrate.SERVICES)
    for env_file in env_files:
        source = env_file.read_text(encoding="utf-8")
        schema_index = source.find("CREATE SCHEMA IF NOT EXISTS")
        commit_index = source.find("connection.commit()", schema_index)
        configure_index = source.find("_configure(connection)", schema_index)
        assert schema_index != -1, f"{env_file} 缺少 CREATE SCHEMA"
        assert commit_index != -1, f"{env_file} 缺少 connection.commit()"
        assert (
            commit_index < configure_index
        ), f"{env_file} 必须在 _configure 前提交引导事务"
