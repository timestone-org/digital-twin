"""部署作业按属主顺序执行迁移与种子，设计见 docker/README.md。"""

from __future__ import annotations

import argparse
import asyncio
import os
import signal
import socket
import sys
from collections.abc import AsyncGenerator, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Self

from pydantic import Field, SecretStr, model_validator
from pydantic_settings import SettingsConfigDict
from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import AsyncConnection, create_async_engine
from sqlalchemy.pool import NullPool

from deploy.tier_bootstrap import (
    bootstrap_non_pg_ai_catalog,
    bootstrap_timeseries_tier,
    bootstrap_vector_tier,
)
from lib.config import EnvSettings, load_settings_or_exit
from lib.db import (
    DatabaseEndpoint,
    NamespaceConfig,
    NamespaceMode,
    PoolProfile,
    TimeSeriesEndpoint,
    VectorEndpoint,
    get_dialect,
    get_timeseries_adapter,
    get_vector_adapter,
)
from lib.errors import DependencyUnavailable
from lib.logging import configure_logging, get_logger

SERVICES: tuple[str, ...] = (  # 默认迁移链顺序
    "auth-server",
    "platform-server",
    "opcua-server",
    "collector-server",
    "realtime-hub",
    "ai-server/assistant",
    "ai-server/knowledge",
    "hierarchy-server",
)
AI_SERVICE = "ai-server"  # AI 服务组合选择名
AI_CHAINS = ("ai-server/assistant", "ai-server/knowledge")  # AI 子迁移链
SERVICE_PREFIXES: tuple[tuple[str, str], ...] = (  # 服务与环境变量前缀映射
    ("auth-server", "AUTH"),
    ("platform-server", "PLATFORM"),
    ("opcua-server", "OPCUA"),
    ("collector-server", "COLLECT"),
    ("realtime-hub", "REALTIME"),
    ("ai-server/assistant", "ASSISTANT"),
    ("ai-server/knowledge", "KNOWLEDGE"),
    ("hierarchy-server", "HIERARCHY"),
)
PLATFORM_ALIASES: tuple[tuple[str, str], ...] = (  # 平台环境变量兼容别名
    ("AUTH_EDGE_SIGNING_SECRET", "PLATFORM_EDGE_SIGNING_SECRET"),
    ("AUTH_EDGE_SERVICE_KEY", "PLATFORM_EDGE_SERVICE_KEY"),
    ("COLLECT_CREDENTIAL_SECRET", "PLATFORM_COLLECT_CREDENTIAL_SECRET"),
    ("OSS_ENDPOINT", "PLATFORM_OBJECTSTORE_ENDPOINT"),
    ("OSS_BUCKET", "PLATFORM_OBJECTSTORE_BUCKET"),
    ("OSS_ACCESS_KEY", "PLATFORM_OBJECTSTORE_ACCESS_KEY"),
    ("OSS_SECRET_KEY", "PLATFORM_OBJECTSTORE_SECRET_KEY"),
    ("OSS_PUBLIC_BASE", "PLATFORM_OBJECTSTORE_PUBLIC_BASE"),
    ("ACSOURCE_HOST", "PLATFORM_SQLSERVER_HOST"),
    ("ACSOURCE_PORT", "PLATFORM_SQLSERVER_PORT"),
    ("ACSOURCE_USER", "PLATFORM_SQLSERVER_USER"),
    ("ACSOURCE_PASSWORD", "PLATFORM_SQLSERVER_PASSWORD"),
    ("ACSOURCE_DB", "PLATFORM_SQLSERVER_DATABASE"),
)
PROCESS_ENVIRONMENT: tuple[str, ...] = (  # 子进程透传基础环境变量
    "PATH",
    "PYTHONPATH",
    "PYTHONUNBUFFERED",
    "PYTHONDONTWRITEBYTECODE",
    "LANG",
    "LC_ALL",
    "HOME",
)
LOCK_NAMESPACE: int = 114637  # 迁移咨询锁命名空间
LOCK_RESOURCE: int = 1  # 迁移咨询锁资源标识
MIGRATION_LOCK_KEY: str = "deployment:migrate"  # 跨方言迁移会话锁键
DATABASE_CALL_TIMEOUT_S: float = 5.0  # 单次数据库调用超时秒数
LOCK_CHECK_INTERVAL_S: float = 1.0  # 锁连接健康检查间隔秒数
PROCESS_STOP_TIMEOUT_S: float = 5.0  # 子进程终止等待超时秒数
_logger = get_logger("deployment.migrate")


class DeploymentFailed(RuntimeError):
    """部署前置条件或属主命令失败。"""


class RunnerSettings(EnvSettings):
    """迁移连接与执行预算，支持关系库、时序库与向量库独立配置。"""

    model_config = SettingsConfigDict(
        extra="ignore", frozen=True, populate_by_name=True
    )
    db_engine: str = "postgresql"
    db_driver: str | None = None
    db_host: str | None = None
    db_port: int | None = Field(default=None, gt=0, le=65535)
    db_user: str | None = None
    db_password: SecretStr | None = None
    db_name: str | None = None
    db_namespace_mode: NamespaceMode | None = None
    db_namespace_prefix: str = ""
    postgres_host: str | None = Field(default=None, min_length=1)
    postgres_port: int | None = Field(default=None, gt=0, le=65535)
    postgres_user: str | None = Field(default=None, min_length=1)
    postgres_password: SecretStr | None = None
    postgres_db: str | None = Field(default=None, min_length=1)
    timeseries_engine: str = "timescaledb"
    timeseries_driver: str | None = None
    timeseries_host: str | None = None
    timeseries_port: int | None = Field(default=None, gt=0, le=65535)
    timeseries_user: str | None = None
    timeseries_password: SecretStr | None = None
    timeseries_db: str | None = None
    vector_engine: str = "pgvector"
    vector_driver: str | None = None
    vector_host: str | None = None
    vector_port: int | None = Field(default=None, gt=0, le=65535)
    vector_user: str | None = None
    vector_password: SecretStr | None = None
    vector_db: str | None = None
    knowledge_embedding_dimensions: int = Field(default=1024, gt=0)
    assistant_enabled: bool = Field(
        default=True, validation_alias="AI_ASSISTANT_ENABLED"
    )
    knowledge_enabled: bool = Field(
        default=True, validation_alias="AI_KNOWLEDGE_ENABLED"
    )
    database_wait_timeout_s: float = Field(
        default=120.0,
        gt=0,
        allow_inf_nan=False,
        validation_alias="MIGRATION_DATABASE_WAIT_TIMEOUT_S",
    )
    command_timeout_s: float = Field(
        default=600.0,
        gt=0,
        allow_inf_nan=False,
        validation_alias="MIGRATION_COMMAND_TIMEOUT_S",
    )

    @model_validator(mode="after")
    def _validate_endpoints(self) -> Self:
        """校验关系库及可选独立时序/向量库连接参数的完整性。"""
        get_dialect(self.db_engine)
        get_timeseries_adapter(self.timeseries_engine)
        get_vector_adapter(self.vector_engine)
        if not self.resolved_host():
            raise ValueError("必须提供 DB_HOST 或 POSTGRES_HOST")
        if not self.resolved_user():
            raise ValueError("必须提供 DB_USER 或 POSTGRES_USER")
        password = self.resolved_password()
        if password is None or not password.get_secret_value():
            raise ValueError("必须提供 DB_PASSWORD 或 POSTGRES_PASSWORD")
        if not self.resolved_db():
            raise ValueError("必须提供 DB_NAME 或 POSTGRES_DB")
        ts_fields = (
            self.timeseries_host,
            self.timeseries_user,
            self.timeseries_password,
            self.timeseries_db,
        )
        if 0 < sum(item is not None for item in ts_fields) < len(ts_fields):
            raise ValueError("独立时序库配置不完整")
        vec_fields = (
            self.vector_host,
            self.vector_user,
            self.vector_password,
            self.vector_db,
        )
        if 0 < sum(item is not None for item in vec_fields) < len(vec_fields):
            raise ValueError("独立向量库配置不完整")
        if (
            self.timeseries_engine != "timescaledb"
            and self.timeseries_host is None
        ):
            raise ValueError(
                f"时序库引擎为 {self.timeseries_engine} 时"
                "必须配置独立时序库 TIMESERIES_*"
            )
        if self.vector_engine != "pgvector" and self.vector_host is None:
            raise ValueError(
                f"向量库引擎为 {self.vector_engine} 时"
                "必须配置独立向量库 VECTOR_*"
            )
        if self.db_engine != "postgresql":
            if self.timeseries_host is None:
                raise ValueError(
                    "非 PostgreSQL 关系库部署必须配置独立时序库 TIMESERIES_*"
                )
            if self.knowledge_enabled and self.vector_host is None:
                raise ValueError(
                    "非 PG 关系库启用知识库时必须配置独立向量库 VECTOR_*"
                )
        return self

    def resolved_host(self) -> str:
        """返回解析后的关系库主机名。"""
        return (self.db_host or self.postgres_host or "").strip()

    def resolved_port(self) -> int:
        """返回解析后的关系库端口号。"""
        if self.db_port is not None:
            return self.db_port
        if self.postgres_port is not None and (
            self.db_engine == "postgresql" or self.db_host is None
        ):
            return self.postgres_port
        return get_dialect(self.db_engine).default_port

    def resolved_user(self) -> str:
        """返回解析后的关系库用户名。"""
        return (self.db_user or self.postgres_user or "").strip()

    def resolved_password(self) -> SecretStr | None:
        """返回解析后的关系库口令。"""
        return self.db_password or self.postgres_password

    def resolved_db(self) -> str:
        """返回解析后的关系库名。"""
        return (self.db_name or self.postgres_db or "").strip()

    def has_dedicated_timeseries(self) -> bool:
        """判断是否配置了独立时序库连接。"""
        return self.timeseries_host is not None

    def has_dedicated_vector(self) -> bool:
        """判断是否配置了独立向量库连接。"""
        return self.vector_host is not None

    def timeseries_endpoint(self) -> TimeSeriesEndpoint | None:
        """构造独立时序库连接端点，未配置时返回 None。"""
        if (
            self.timeseries_host is None
            or self.timeseries_user is None
            or self.timeseries_password is None
            or self.timeseries_db is None
        ):
            return None
        port = (
            self.timeseries_port
            if self.timeseries_port is not None
            else get_timeseries_adapter(self.timeseries_engine).default_port
        )
        return TimeSeriesEndpoint(
            host=self.timeseries_host,
            port=port,
            user=self.timeseries_user,
            password=self.timeseries_password.get_secret_value(),
            database=self.timeseries_db,
            driver=self.timeseries_driver,
        )

    def vector_endpoint(self) -> VectorEndpoint | None:
        """构造独立向量库连接端点，未配置时返回 None。"""
        if (
            self.vector_host is None
            or self.vector_user is None
            or self.vector_password is None
            or self.vector_db is None
        ):
            return None
        port = (
            self.vector_port
            if self.vector_port is not None
            else get_vector_adapter(self.vector_engine).default_port
        )
        return VectorEndpoint(
            host=self.vector_host,
            port=port,
            user=self.vector_user,
            password=self.vector_password.get_secret_value(),
            database=self.vector_db,
            driver=self.vector_driver,
        )

    def database_url(self) -> str:
        """按所选数据库方言构建异步连接串。"""
        adapter = get_dialect(self.db_engine)
        password = self.resolved_password()
        return adapter.build_async_url(
            DatabaseEndpoint(
                host=self.resolved_host(),
                port=self.resolved_port(),
                user=self.resolved_user(),
                password=(
                    "" if password is None else password.get_secret_value()
                ),
                database=self.resolved_db(),
                driver=self.db_driver,
            )
        )

    def namespace_config(self) -> NamespaceConfig:
        """返回解析后的关系库物理命名空间映射配置。"""
        adapter = get_dialect(self.db_engine)
        mode = (
            self.db_namespace_mode
            or adapter.capabilities.default_namespace_mode
        )
        return NamespaceConfig(mode=mode, prefix=self.db_namespace_prefix)

    def ai_chains(self) -> tuple[str, ...]:
        """返回当前部署启用的 AI 迁移链。"""
        choices = zip(
            AI_CHAINS,
            (self.assistant_enabled, self.knowledge_enabled),
            strict=True,
        )
        return tuple(chain for chain, active in choices if active)


@dataclass(frozen=True)
class Command:
    """一个服务目录下的独立进程命令。"""

    service: str
    argv: tuple[str, ...]
    cwd: Path


def migration_target(name: str) -> str:
    """兼容既有部署脚本中的单链选择参数。Args: name。"""
    if name == "ai-assistant":
        return "ai-server/assistant"
    if name == "knowledge-server":
        return "ai-server/knowledge"
    return name


def select_services(
    requested: Sequence[str] | None,
    *,
    settings: RunnerSettings | None = None,
    skip_ai: bool = False,
) -> tuple[str, ...]:
    """验证并按固定顺序选择迁移链。Args: requested, settings, skip_ai。"""
    selected = {migration_target(name) for name in requested or ()}
    unknown = selected - {*SERVICES, AI_SERVICE}
    if unknown:
        raise DeploymentFailed(f"未知服务：{', '.join(sorted(unknown))}")
    if skip_ai and selected.intersection((*AI_CHAINS, AI_SERVICE)):
        raise DeploymentFailed("--skip-ai 不能与 AI 迁移选择并用")
    if not requested:
        selected = set(SERVICES).difference(AI_CHAINS)
    if not skip_ai and (not requested or AI_SERVICE in selected):
        selected.update(settings.ai_chains() if settings else AI_CHAINS)
    return tuple(service for service in SERVICES if service in selected)


def build_commands(services: Sequence[str], root: Path) -> tuple[Command, ...]:
    """构建迁移执行命令列表。Args: services, root。"""
    commands: list[Command] = []
    for service in services:
        if service not in SERVICES:
            raise DeploymentFailed(f"未知迁移链：{service}")
        directory = root / "services" / service
        commands.append(
            Command(
                service,
                (sys.executable, "-m", "alembic", "upgrade", "head"),
                directory,
            )
        )
        if service in ("auth-server", "platform-server"):
            commands.append(
                Command(
                    service,
                    (sys.executable, "-m", "scripts.seed"),
                    directory,
                )
            )
    return tuple(commands)


def _inject_relational_env(
    environment: dict[str, str], prefix: str, settings: RunnerSettings
) -> None:
    """向子进程注入关系库新旧两套连接环境变量。

    Args: environment, prefix, settings。
    """
    password_secret = settings.resolved_password()
    password = (
        "" if password_secret is None else password_secret.get_secret_value()
    )
    host = settings.resolved_host()
    port = str(settings.resolved_port())
    user = settings.resolved_user()
    database = settings.resolved_db()
    for name, value in (
        ("HOST", host),
        ("PORT", port),
        ("USER", user),
        ("PASSWORD", password),
        ("DB", database),
    ):
        environment[f"{prefix}_POSTGRES_{name}"] = value
    for name, value in (
        ("ENGINE", settings.db_engine),
        ("HOST", host),
        ("PORT", port),
        ("USER", user),
        ("PASSWORD", password),
        ("NAME", database),
    ):
        environment[f"{prefix}_DB_{name}"] = value
    if settings.db_driver is not None:
        environment[f"{prefix}_DB_DRIVER"] = settings.db_driver
    if settings.db_namespace_mode is not None:
        environment[f"{prefix}_DB_NAMESPACE_MODE"] = settings.db_namespace_mode
    if settings.db_namespace_prefix:
        environment[f"{prefix}_DB_NAMESPACE_PREFIX"] = (
            settings.db_namespace_prefix
        )


def build_environment(
    service: str, settings: RunnerSettings, source: Mapping[str, str]
) -> dict[str, str]:
    """构建子进程所需环境变量。Args: service, settings, source。"""
    prefix = dict(SERVICE_PREFIXES)[service]
    environment = {
        name: value
        for name, value in source.items()
        if name.startswith(f"{prefix}_") or name in PROCESS_ENVIRONMENT
    }
    _inject_relational_env(environment, prefix, settings)
    if service in ("platform-server", "collector-server"):
        _inject_timeseries_env(environment, prefix, settings)
    if service in ("platform-server", "ai-server/knowledge"):
        _inject_vector_env(environment, prefix, settings)
    if service in ("auth-server", "platform-server"):
        for name in ("HOST", "PORT", "PASSWORD", "DB", "TIMEOUT_S"):
            value = source.get(f"REDIS_{name}")
            if value is not None:
                environment.setdefault(f"{prefix}_REDIS_{name}", value)
    if service == "platform-server":
        for name, target in PLATFORM_ALIASES:
            value = source.get(name)
            if value:
                environment.setdefault(target, value)
        environment.pop("PLATFORM_LLM_PROVIDER_SECRET", None)
    return environment


def _inject_timeseries_env(
    environment: dict[str, str], prefix: str, settings: RunnerSettings
) -> None:
    """按需向子进程注入独立时序库连接环境变量。

    Args: environment, prefix, settings。
    """
    endpoint = settings.timeseries_endpoint()
    if endpoint is None:
        return
    environment[f"{prefix}_TIMESERIES_ENGINE"] = settings.timeseries_engine
    environment[f"{prefix}_TIMESERIES_HOST"] = endpoint.host
    environment[f"{prefix}_TIMESERIES_PORT"] = str(endpoint.port)
    environment[f"{prefix}_TIMESERIES_USER"] = endpoint.user
    environment[f"{prefix}_TIMESERIES_PASSWORD"] = endpoint.password
    environment[f"{prefix}_TIMESERIES_DB"] = endpoint.database
    if endpoint.driver is not None:
        environment[f"{prefix}_TIMESERIES_DRIVER"] = endpoint.driver


def _inject_vector_env(
    environment: dict[str, str], prefix: str, settings: RunnerSettings
) -> None:
    """按需向子进程注入独立向量库连接环境变量。

    Args: environment, prefix, settings。
    """
    endpoint = settings.vector_endpoint()
    if endpoint is None:
        return
    environment[f"{prefix}_VECTOR_ENGINE"] = settings.vector_engine
    environment[f"{prefix}_VECTOR_HOST"] = endpoint.host
    environment[f"{prefix}_VECTOR_PORT"] = str(endpoint.port)
    environment[f"{prefix}_VECTOR_USER"] = endpoint.user
    environment[f"{prefix}_VECTOR_PASSWORD"] = endpoint.password
    environment[f"{prefix}_VECTOR_DB"] = endpoint.database
    if endpoint.driver is not None:
        environment[f"{prefix}_VECTOR_DRIVER"] = endpoint.driver


async def close_connection(connection: AsyncConnection) -> None:
    """有界关闭会话。Args: connection。"""
    try:
        await asyncio.wait_for(connection.close(), DATABASE_CALL_TIMEOUT_S)
    except (SQLAlchemyError, OSError, TimeoutError):
        _logger.warning("migration_connection_close_failed", "关闭迁移会话失败")


@asynccontextmanager
async def connect_database(
    settings: RunnerSettings,
) -> AsyncGenerator[AsyncConnection]:
    """等待真实认证与查询成功，超出预算即退出。Args: settings。"""
    adapter = get_dialect(settings.db_engine)
    connect_args = adapter.build_connect_args(
        PoolProfile(connect_timeout_s=DATABASE_CALL_TIMEOUT_S),
        search_path=None,
    )
    if adapter.name == "postgresql":
        connect_args = {
            "timeout": DATABASE_CALL_TIMEOUT_S,
            "command_timeout": DATABASE_CALL_TIMEOUT_S,
        }
    engine = create_async_engine(
        settings.database_url(),
        poolclass=NullPool,
        hide_parameters=True,
        connect_args=connect_args,
    )
    connection: AsyncConnection | None = None
    deadline = (
        asyncio.get_running_loop().time() + settings.database_wait_timeout_s
    )
    try:
        while asyncio.get_running_loop().time() < deadline:
            remaining = deadline - asyncio.get_running_loop().time()
            try:
                async with asyncio.timeout(remaining):
                    connection = await engine.connect()
                    await connection.execute(text("SELECT 1"))
                    await connection.commit()
                break
            except (SQLAlchemyError, OSError, TimeoutError):
                if connection is not None:
                    await close_connection(connection)
                    connection = None
                remaining = deadline - asyncio.get_running_loop().time()
                if remaining > 0:
                    await asyncio.sleep(min(1.0, remaining))
        if connection is None:
            raise DeploymentFailed("数据库未就绪，迁移等待已超时")
        yield connection
    finally:
        if connection is not None:
            await close_connection(connection)
        await asyncio.wait_for(engine.dispose(), DATABASE_CALL_TIMEOUT_S)


async def check_connection(connection: AsyncConnection) -> None:
    """丢失持锁会话时关闭执行路径。Args: connection。"""
    if connection.closed is True or connection.invalidated is True:
        raise DeploymentFailed("迁移锁连接已丢失，已停止执行")
    try:
        async with asyncio.timeout(DATABASE_CALL_TIMEOUT_S):
            await connection.execute(text("SELECT 1"))
            await connection.commit()
    except (SQLAlchemyError, OSError, TimeoutError) as error:
        raise DeploymentFailed("迁移锁连接已丢失，已停止执行") from error


async def stop_process(process: asyncio.subprocess.Process) -> None:
    """先终止、超时再杀死子进程。Args: process。"""
    if process.returncode is not None:
        return
    try:
        process.terminate()
    except ProcessLookupError:
        return
    try:
        await asyncio.wait_for(process.wait(), PROCESS_STOP_TIMEOUT_S)
    except TimeoutError:
        try:
            process.kill()
        except ProcessLookupError:
            return
        await asyncio.wait_for(process.wait(), PROCESS_STOP_TIMEOUT_S)


async def start_process(
    command: Command, settings: RunnerSettings, source: Mapping[str, str]
) -> asyncio.subprocess.Process:
    """启动迁移命令子进程并在取消时清理。Args: command, settings, source。"""
    spawning = asyncio.create_task(
        asyncio.create_subprocess_exec(
            *command.argv,
            cwd=command.cwd,
            env=build_environment(command.service, settings, source),
        )
    )
    try:
        return await asyncio.shield(spawning)
    except asyncio.CancelledError:
        process = await spawning
        await stop_process(process)
        raise


async def run_command(
    command: Command,
    settings: RunnerSettings,
    connection: AsyncConnection,
    environment: Mapping[str, str] | None = None,
) -> int:
    """执行命令并在超时、取消或丢锁时终止进程。

    Args: command, settings, connection, environment。
    """
    source = os.environ if environment is None else environment
    process = await start_process(command, settings, source)
    waiting = asyncio.create_task(process.wait())
    try:
        async with asyncio.timeout(settings.command_timeout_s):
            while not waiting.done():
                await asyncio.wait({waiting}, timeout=LOCK_CHECK_INTERVAL_S)
                await check_connection(connection)
            return waiting.result()
    except TimeoutError as error:
        await stop_process(process)
        raise DeploymentFailed(
            f"{command.service} 迁移命令超时，已停止"
        ) from error
    except (DeploymentFailed, asyncio.CancelledError):
        await stop_process(process)
        raise
    finally:
        if not waiting.done():
            waiting.cancel()
        await asyncio.gather(waiting, return_exceptions=True)


async def run_commands(
    commands: Sequence[Command],
    settings: RunnerSettings,
    connection: AsyncConnection,
    environment: Mapping[str, str] | None = None,
) -> None:
    """按顺序执行命令列表，任一失败即中止。

    Args: commands, settings, connection, environment。
    """
    for command in commands:
        await check_connection(connection)
        _logger.info(
            "migration_command_started",
            "执行属主命令",
            service=command.service,
            command=" ".join(command.argv[1:]),
        )
        result = await run_command(command, settings, connection, environment)
        if result != 0:
            raise DeploymentFailed(
                f"{command.service} 命令失败，退出码 {result}"
            )


async def run_locked(
    commands: Sequence[Command],
    settings: RunnerSettings,
    connection: AsyncConnection,
    environment: Mapping[str, str] | None = None,
    *,
    services: Sequence[str] | None = None,
) -> None:
    """在互斥保护下执行迁移命令计划与独立存储层建表。

    Args: commands, settings, connection, environment, services。
    """
    adapter = get_dialect(settings.db_engine)
    if adapter.name == "postgresql":
        acq_sql = "SELECT pg_try_advisory_lock(:namespace, :resource)"
        rel_sql = "SELECT pg_advisory_unlock(:namespace, :resource)"
        acq_params: Mapping[str, object] = {
            "namespace": LOCK_NAMESPACE,
            "resource": LOCK_RESOURCE,
        }
        rel_params = acq_params
    else:
        acq_sql, acq_params = adapter.session_lock_acquire_sql(
            MIGRATION_LOCK_KEY, timeout_s=0
        )
        rel_sql, rel_params = adapter.session_lock_release_sql(
            MIGRATION_LOCK_KEY
        )
    acquired = await asyncio.wait_for(
        connection.scalar(text(acq_sql), acq_params),
        DATABASE_CALL_TIMEOUT_S,
    )
    if not adapter.is_session_lock_acquired(acquired):
        raise DeploymentFailed("其他迁移作业正在执行，本次部署已拒绝")
    try:
        await asyncio.wait_for(connection.commit(), DATABASE_CALL_TIMEOUT_S)
        await run_commands(commands, settings, connection, environment)
        if services is not None:
            await bootstrap_dedicated_tiers(settings, services=services)
    finally:
        try:
            await asyncio.wait_for(
                connection.scalar(text(rel_sql), rel_params),
                DATABASE_CALL_TIMEOUT_S,
            )
            await asyncio.wait_for(connection.commit(), DATABASE_CALL_TIMEOUT_S)
        except (SQLAlchemyError, OSError, TimeoutError):
            _logger.warning(
                "migration_lock_release_failed", "迁移会话结束时释放锁失败"
            )


async def bootstrap_dedicated_tiers(
    settings: RunnerSettings, *, services: Sequence[str] | None = None
) -> None:
    """在配置了独立时序库、独立向量库或非 PG AI 目录时执行幂等建表。

    Args: settings, services。
    """
    selected = set(services) if services is not None else set(SERVICES)
    include_ai = bool(selected.intersection(AI_CHAINS))
    if settings.db_engine != "postgresql" and include_ai:
        await bootstrap_non_pg_ai_catalog(
            settings.database_url(),
            db_engine=settings.db_engine,
            namespace=settings.namespace_config(),
        )
    timeseries = settings.timeseries_endpoint()
    if timeseries is not None:
        await bootstrap_timeseries_tier(
            settings.timeseries_engine,
            timeseries,
            wait_timeout_s=settings.database_wait_timeout_s,
        )
    vector = settings.vector_endpoint()
    if vector is not None:
        await bootstrap_vector_tier(
            settings.vector_engine,
            vector,
            embedding_dimensions=settings.knowledge_embedding_dimensions,
            include_knowledge=("ai-server/knowledge" in selected),
            wait_timeout_s=settings.database_wait_timeout_s,
        )


async def execute(
    services: Sequence[str],
    settings: RunnerSettings,
    environment: Mapping[str, str],
    root: Path,
) -> None:
    """在持锁连接上完成部署迁移、种子与独立库初始化计划。

    Args: services, settings, environment, root。
    """
    task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    if task is not None:
        loop.add_signal_handler(signal.SIGTERM, task.cancel)
    try:
        commands = build_commands(services, root)
        async with connect_database(settings) as connection:
            await run_locked(
                commands,
                settings,
                connection,
                environment,
                services=services,
            )
        _logger.info("migration_completed", "部署迁移与种子已完成")
    finally:
        loop.remove_signal_handler(signal.SIGTERM)


def main() -> None:
    """部署迁移的命令行入口。"""
    parser = argparse.ArgumentParser(description="执行服务属主迁移与种子")
    parser.add_argument(
        "--service",
        action="append",
        type=migration_target,
        choices=(*SERVICES, AI_SERVICE),
    )
    parser.add_argument(
        "--skip-ai", action="store_true", help="跳过两条 AI 迁移链"
    )
    arguments = parser.parse_args()
    if arguments.skip_ai:
        os.environ["AI_KNOWLEDGE_ENABLED"] = "false"
        os.environ["AI_ASSISTANT_ENABLED"] = "false"
    settings = load_settings_or_exit(RunnerSettings)
    configure_logging(
        service="database-migrate",
        role="migration",
        instance=socket.gethostname(),
        level="INFO",
        log_format="json",
    )
    try:
        asyncio.run(
            execute(
                select_services(
                    arguments.service,
                    settings=settings,
                    skip_ai=arguments.skip_ai,
                ),
                settings,
                dict(os.environ),
                Path(__file__).resolve().parent.parent,
            )
        )
    except (
        DeploymentFailed,
        DependencyUnavailable,
        RuntimeError,
        asyncio.CancelledError,
        SQLAlchemyError,
        OSError,
        TimeoutError,
    ) as error:
        message = (
            str(error)
            if isinstance(error, DeploymentFailed)
            else "迁移已中止或前置调用失败"
        )
        _logger.error("migration_failed", message)
        raise SystemExit(1) from None


if __name__ == "__main__":
    main()
