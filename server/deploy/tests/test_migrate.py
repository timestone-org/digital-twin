"""部署迁移的顺序、互斥、超时与失败关闭契约。"""

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, Mock

import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.exc import OperationalError

from deploy import migrate, tier_bootstrap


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
    """验证子进程注入新关系库凭据并清除父进程残留旧版 POSTGRES_* 凭据。"""
    settings = make_settings()
    environment = migrate.build_environment(
        "platform-server",
        settings,
        {
            "PLATFORM_POSTGRES_USER": "wrong-runtime-user",
            "PLATFORM_POSTGRES_HOST": "wrong-database.test",
            "PLATFORM_POSTGRES_PORT": "9999",
            "PLATFORM_POSTGRES_PASSWORD": "wrong-password",
            "PLATFORM_POSTGRES_DB": "wrong-db",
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
    assert environment["PLATFORM_DB_ENGINE"] == "postgresql"
    assert environment["PLATFORM_DB_HOST"] == "database.test"
    assert environment["PLATFORM_DB_PORT"] == "5432"
    assert environment["PLATFORM_DB_USER"] == "owner"
    assert environment["PLATFORM_DB_PASSWORD"] == "test-only-password"
    assert environment["PLATFORM_DB_NAME"] == "digitaltwin_test"
    for suffix in ("HOST", "PORT", "USER", "PASSWORD", "DB"):
        assert f"PLATFORM_POSTGRES_{suffix}" not in environment
    assert environment["PLATFORM_EDGE_SIGNING_SECRET"] == "test-edge-signing"
    assert environment["PLATFORM_SQLSERVER_DATABASE"] == "ems"
    assert environment["PLATFORM_OBJECTSTORE_ENDPOINT"] == "http://objects.test"
    assert "KNOWLEDGE_MODEL_API_KEY" not in environment


def test_runner_settings_single_schema_namespace_sets_target_database() -> None:
    """验证迁移配置在 single_schema 模式下将目标命名空间绑定到解析库名。"""
    settings = make_settings(db_namespace_mode="single_schema")
    namespace = settings.namespace_config()
    assert namespace.mode == "single_schema"
    assert namespace.target_namespace == "digitaltwin_test"
    assert namespace.translate_map(("platform",)) == {
        "platform": "digitaltwin_test"
    }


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
    """验证各服务迁移环境统一委托跨方言运行器且先建命名空间并提交。"""
    server_root = Path(__file__).resolve().parents[2]
    services_root = server_root / "services"
    env_files = sorted(services_root.glob("**/migrations/env.py"))
    assert len(env_files) == len(migrate.SERVICES)
    for env_file in env_files:
        source = env_file.read_text(encoding="utf-8")
        assert (
            "run_service_migrations" in source
        ), f"{env_file} 必须通过 lib.db.migrations.run_service_migrations 运行"
    runner_source = (server_root / "lib/src/lib/db/migrations.py").read_text(
        encoding="utf-8"
    )
    ns_index = runner_source.find("adapter.ensure_namespace_sql")
    commit_index = runner_source.find("connection.commit()", ns_index)
    configure_index = runner_source.find("context.configure(", ns_index)
    assert ns_index != -1
    assert commit_index != -1
    assert commit_index < configure_index


def _mysql_tri_db_overrides(**extra: object) -> dict[str, object]:
    """构造完整的非 PG 三库配置覆盖项。Args: extra。"""
    base: dict[str, object] = {
        "db_engine": "mysql",
        "postgres_port": 3306,
        "timeseries_host": "ts.internal",
        "timeseries_user": "dt_ts",
        "timeseries_password": SecretStr("ts-secret"),
        "timeseries_db": "dt_ts_db",
        "vector_host": "vec.internal",
        "vector_user": "dt_vec",
        "vector_password": SecretStr("vec-secret"),
        "vector_db": "dt_vec_db",
    }
    base.update(extra)
    return base


def test_runner_settings_builds_mysql_database_url() -> None:
    """验证 MySQL 方言生成 aiomysql 连接串并要求独立时序与向量库。"""
    settings = make_settings(**_mysql_tri_db_overrides())
    assert settings.database_url() == (
        "mysql+aiomysql://owner:test-only-password@database.test:3306"
        "/digitaltwin_test?charset=utf8mb4"
    )
    with pytest.raises(ValidationError, match="TIMESERIES"):
        make_settings(db_engine="mysql", postgres_port=3306)
    with pytest.raises(ValidationError, match="VECTOR"):
        make_settings(
            db_engine="mysql",
            postgres_port=3306,
            timeseries_host="ts.internal",
            timeseries_user="dt_ts",
            timeseries_password=SecretStr("ts-secret"),
            timeseries_db="dt_ts_db",
            knowledge_enabled=True,
        )
    no_ai = make_settings(
        db_engine="mysql",
        postgres_port=3306,
        timeseries_host="ts.internal",
        timeseries_user="dt_ts",
        timeseries_password=SecretStr("ts-secret"),
        timeseries_db="dt_ts_db",
        knowledge_enabled=False,
    )
    assert no_ai.has_dedicated_vector() is False


@pytest.mark.asyncio
async def test_mysql_session_lock_acquires_and_releases_via_get_lock(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 MySQL 迁移互斥使用 GET_LOCK 与 RELEASE_LOCK。Args: monkeypatch。"""
    settings = make_settings(**_mysql_tri_db_overrides())
    connection = AsyncMock()
    connection.scalar.return_value = 1
    process = AsyncMock()
    bootstrap = AsyncMock()
    monkeypatch.setattr(migrate, "run_commands", process)
    monkeypatch.setattr(migrate, "bootstrap_dedicated_tiers", bootstrap)
    await migrate.run_locked(
        (), settings, connection, services=("platform-server",)
    )
    assert "GET_LOCK" in str(connection.scalar.await_args_list[0].args[0])
    assert "RELEASE_LOCK" in str(connection.scalar.await_args_list[-1].args[0])
    bootstrap.assert_awaited_once()
    process.assert_awaited_once()

    busy_connection = AsyncMock()
    busy_connection.scalar.return_value = 0
    with pytest.raises(migrate.DeploymentFailed, match="其他迁移作业"):
        await migrate.run_locked((), settings, busy_connection)


@pytest.mark.asyncio
async def test_mysql_connect_database_passes_mysql_connect_args(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证 MySQL 迁移连接建立时注入方言连接参数。Args: monkeypatch。"""
    captured: dict[str, object] = {}
    connection = AsyncMock()
    engine = AsyncMock()
    engine.connect = AsyncMock(return_value=connection)

    def fake_create(url: str, **kwargs: object) -> AsyncMock:
        """捕获异步引擎构造参数并返回模拟引擎。Args: url, kwargs。"""
        captured["url"] = url
        captured["connect_args"] = kwargs.get("connect_args")
        return engine

    monkeypatch.setattr(migrate, "create_async_engine", fake_create)
    settings = make_settings(**_mysql_tri_db_overrides())
    async with migrate.connect_database(settings) as actual:
        assert actual is connection
    assert str(captured["url"]).startswith("mysql+aiomysql://")
    assert captured["connect_args"] == {
        "connect_timeout": 5,
        "charset": "utf8mb4",
        "autocommit": False,
    }


def test_runner_settings_supports_independent_tri_db_configuration() -> None:
    """验证迁移配置支持关系库、时序库与向量库完全独立配置。"""
    settings = migrate.RunnerSettings.model_validate(
        {
            "db_engine": "mysql",
            "db_host": "mysql.internal",
            "db_port": 3307,
            "db_user": "dt_rel",
            "db_password": SecretStr("rel-secret"),
            "db_name": "dt_main",
            "db_namespace_mode": "multi_database",
            "db_namespace_prefix": "dt_",
            "timeseries_engine": "timescaledb",
            "timeseries_host": "ts.internal",
            "timeseries_port": 5433,
            "timeseries_user": "dt_ts",
            "timeseries_password": SecretStr("ts-secret"),
            "timeseries_db": "dt_ts_db",
            "vector_engine": "pgvector",
            "vector_host": "vec.internal",
            "vector_port": 5434,
            "vector_user": "dt_vec",
            "vector_password": SecretStr("vec-secret"),
            "vector_db": "dt_vec_db",
            "database_wait_timeout_s": 0.05,
            "command_timeout_s": 0.05,
        }
    )
    assert settings.database_url() == (
        "mysql+aiomysql://dt_rel:rel-secret@mysql.internal:3307"
        "/dt_main?charset=utf8mb4"
    )
    assert settings.has_dedicated_timeseries() is True
    assert settings.has_dedicated_vector() is True
    ts_endpoint = settings.timeseries_endpoint()
    vec_endpoint = settings.vector_endpoint()
    assert ts_endpoint is not None
    assert ts_endpoint.host == "ts.internal"
    assert ts_endpoint.port == 5433
    assert ts_endpoint.database == "dt_ts_db"
    assert vec_endpoint is not None
    assert vec_endpoint.host == "vec.internal"
    assert vec_endpoint.port == 5434
    assert vec_endpoint.database == "dt_vec_db"


@pytest.mark.parametrize(
    "partial",
    [
        {"timeseries_host": "ts.internal"},
        {"vector_host": "vec.internal"},
    ],
)
def test_runner_settings_rejects_partial_dedicated_tier_config(
    partial: dict[str, object],
) -> None:
    """验证独立时序库或向量库配置残缺时被拒绝。Args: partial。"""
    with pytest.raises(ValidationError):
        make_settings(**partial)


def test_build_environment_injects_tri_db_variables_by_service() -> None:
    """验证子进程环境变量按服务边界精确注入三库配置。"""
    settings = migrate.RunnerSettings.model_validate(
        {
            "db_engine": "mysql",
            "db_host": "mysql.internal",
            "db_port": 3306,
            "db_user": "dt_rel",
            "db_password": SecretStr("rel-secret"),
            "db_name": "dt_main",
            "db_namespace_mode": "multi_database",
            "db_namespace_prefix": "dt_",
            "timeseries_host": "ts.internal",
            "timeseries_user": "dt_ts",
            "timeseries_password": SecretStr("ts-secret"),
            "timeseries_db": "dt_ts_db",
            "vector_host": "vec.internal",
            "vector_user": "dt_vec",
            "vector_password": SecretStr("vec-secret"),
            "vector_db": "dt_vec_db",
            "database_wait_timeout_s": 0.05,
            "command_timeout_s": 0.05,
        }
    )
    platform_env = migrate.build_environment("platform-server", settings, {})
    assert platform_env["PLATFORM_DB_ENGINE"] == "mysql"
    assert platform_env["PLATFORM_DB_NAMESPACE_MODE"] == "multi_database"
    assert platform_env["PLATFORM_DB_NAMESPACE_PREFIX"] == "dt_"
    assert platform_env["PLATFORM_TIMESERIES_HOST"] == "ts.internal"
    assert platform_env["PLATFORM_VECTOR_HOST"] == "vec.internal"

    collector_env = migrate.build_environment("collector-server", settings, {})
    assert collector_env["COLLECT_TIMESERIES_HOST"] == "ts.internal"
    assert "COLLECT_VECTOR_HOST" not in collector_env

    knowledge_env = migrate.build_environment(
        "ai-server/knowledge", settings, {}
    )
    assert knowledge_env["KNOWLEDGE_VECTOR_HOST"] == "vec.internal"
    assert "KNOWLEDGE_TIMESERIES_HOST" not in knowledge_env

    auth_env = migrate.build_environment("auth-server", settings, {})
    assert auth_env["AUTH_DB_ENGINE"] == "mysql"
    assert "AUTH_TIMESERIES_HOST" not in auth_env
    assert "AUTH_VECTOR_HOST" not in auth_env


@pytest.mark.asyncio
async def test_bootstrap_dedicated_tiers_calls_bootstrappers_only_when_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证独立时序与向量库仅在显式配置时初始化。Args: monkeypatch。"""
    ts_mock = AsyncMock()
    vec_mock = AsyncMock()
    monkeypatch.setattr(migrate, "bootstrap_timeseries_tier", ts_mock)
    monkeypatch.setattr(migrate, "bootstrap_vector_tier", vec_mock)

    await migrate.bootstrap_dedicated_tiers(make_settings())
    ts_mock.assert_not_awaited()
    vec_mock.assert_not_awaited()

    dedicated = make_settings(
        timeseries_host="ts.internal",
        timeseries_user="dt_ts",
        timeseries_password=SecretStr("ts-secret"),
        timeseries_db="dt_ts_db",
        vector_host="vec.internal",
        vector_user="dt_vec",
        vector_password=SecretStr("vec-secret"),
        vector_db="dt_vec_db",
        knowledge_embedding_dimensions=768,
    )
    await migrate.bootstrap_dedicated_tiers(dedicated)
    ts_mock.assert_awaited_once()
    vec_mock.assert_awaited_once()
    assert vec_mock.await_args.kwargs["embedding_dimensions"] == 768


def test_tier_bootstrap_ddl_covers_hypertables_and_halfvec_tables() -> None:
    """验证独立时序库与向量库 DDL 包含生产级超表选项与半精度维度折叠。"""
    ts_sql = "\n".join(tier_bootstrap._TIMESERIES_DDL)
    assert "collect.point_history" in ts_sql
    assert "point_code TEXT NOT NULL" in ts_sql
    assert "create_default_indexes => FALSE" in ts_sql
    assert "INTERVAL '6 hours'" in ts_sql
    assert "platform.dataset_records" in ts_sql
    assert "CHECK (source IN ('collect', 'import', 'manual'))" in ts_sql

    vec_sql = "\n".join(tier_bootstrap._vector_ddl(1024))
    assert "platform.collect_point_embeddings" in vec_sql
    assert "knowledge.kb_chunk_embeddings" in vec_sql
    assert "knowledge.vector(1024)" in vec_sql
    assert "knowledge.halfvec(2048)" in vec_sql
    assert "halfvec_cosine_ops" in vec_sql

    folded_sql = "\n".join(tier_bootstrap._vector_ddl(2048))
    assert "knowledge.vector(1024)" in folded_sql
    assert "knowledge.halfvec(2048)" in folded_sql

    no_kb_sql = "\n".join(
        tier_bootstrap._vector_ddl(1024, include_knowledge=False)
    )
    assert "platform.collect_point_embeddings" in no_kb_sql
    assert "knowledge.kb_chunk_embeddings" not in no_kb_sql
