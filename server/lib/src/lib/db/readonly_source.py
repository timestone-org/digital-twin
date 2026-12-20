"""提供外部只读 SQL 数据源的查询、元数据读取与健康检查能力。"""

import asyncio
import math
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from typing import Protocol

from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import SQLAlchemyError

from lib.errors.base import DependencyUnavailable
from lib.logging.logger import get_logger

_logger = get_logger("lib.db.readonly")

_DEPENDENCY = "sql-source"  # 下游依赖名称
_IDENTIFIER = re.compile(r"[A-Za-z0-9_]{1,128}")  # 裸标识符白名单
_COLUMNS_SQL = (  # 查询对象列元数据的语句
    "SELECT TABLE_NAME, COLUMN_NAME, DATA_TYPE"
    " FROM INFORMATION_SCHEMA.COLUMNS"
    " WHERE TABLE_NAME IN ({placeholders})"
)


def quote_identifier(name: str) -> str:
    """校验裸标识符并返回方括号引用形式。

    Args: name。
    """
    if _IDENTIFIER.fullmatch(name) is None:
        raise ValueError(f"标识符不合法：{name!r}")
    return f"[{name}]"


@dataclass(frozen=True)
class SourceProfile:
    """定义外部只读数据源连接池、字符集与超时配置。"""

    pool_size: int = 5
    pool_recycle_s: int = 3600
    login_timeout_s: float = 5.0
    query_timeout_s: float = 15.0
    charset: str = "UTF-8"

    @property
    def call_budget_s(self) -> float:
        """返回单次调用的总超时预算（秒）。"""
        return self.login_timeout_s + self.query_timeout_s


DEFAULT_SOURCE = SourceProfile()  # 默认只读源配置


class EngineFactory(Protocol):
    """定义同步数据库引擎工厂协议。"""

    def __call__(self, url: str, **options: object) -> Engine:
        """创建数据库引擎实例。

        Args: url, **options。
        """
        ...


class ReadOnlySqlSource:
    """封装外部只读 SQL 数据源的查询与生命周期管理。"""

    def __init__(
        self,
        *,
        dsn: str,
        profile: SourceProfile = DEFAULT_SOURCE,
        factory: EngineFactory = create_engine,
    ) -> None:
        """初始化只读数据源句柄。

        Args: dsn, profile, factory。
        """
        self._profile = profile
        connect_args: dict[str, object] = {
            "login_timeout": math.ceil(profile.login_timeout_s),
            "timeout": math.ceil(profile.query_timeout_s),
            "charset": profile.charset,
        }
        if "pymssql" in dsn.split("://", 1)[0]:
            connect_args["use_datetime2"] = True
        self._engine = factory(
            dsn,
            pool_size=profile.pool_size,
            pool_recycle=profile.pool_recycle_s,
            pool_pre_ping=True,
            connect_args=connect_args,
        )

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """执行只读查询并返回按列名映射的结果列表。

        Args: sql, params（绑定参数映射）。
        """
        bound = dict(params)
        return await self._run(lambda: self._read(sql, bound))

    async def describe_columns(
        self, object_names: Sequence[str]
    ) -> dict[str, dict[str, str]]:
        """查询指定数据对象的列名与数据类型映射。

        Args: object_names。
        """
        if not object_names:
            return {}
        params: dict[str, object] = {
            f"name_{position}": name
            for position, name in enumerate(object_names)
        }
        placeholders = ", ".join(f":{key}" for key in params)
        rows = await self.fetch_all(
            _COLUMNS_SQL.format(placeholders=placeholders), params
        )
        return _group_by_object(rows)

    async def ping(self) -> bool:
        """检测只读数据源连通性。"""
        try:
            await self.fetch_all("SELECT 1 AS probe", {})
        except Exception as error:
            _logger.warning(
                "sql_source_ping_failed", "只读数据源不可达", error=error
            )
            return False
        return True

    async def dispose(self) -> None:
        """关闭并释放连接池资源。"""
        await asyncio.to_thread(self._engine.dispose)

    def _read(
        self, sql: str, params: dict[str, object]
    ) -> list[dict[str, object]]:
        """执行只读 SQL 查询并收集结果行。

        Args: sql, params。
        """
        with self._engine.connect() as connection:
            rows = connection.execute(text(sql), params).mappings().all()
        return [dict(row) for row in rows]

    async def _run[ResultT](self, work: Callable[[], ResultT]) -> ResultT:
        """在总超时预算内执行只读操作并转换依赖异常。

        Args: work。
        """
        try:
            async with asyncio.timeout(self._profile.call_budget_s):
                return await asyncio.to_thread(work)
        except (SQLAlchemyError, TimeoutError) as error:
            raise DependencyUnavailable(
                "只读数据源暂时不可用",
                context={"dependency": _DEPENDENCY},
            ) from error


def _group_by_object(
    rows: Sequence[Mapping[str, object]],
) -> dict[str, dict[str, str]]:
    """按对象名分组整理列元数据映射。

    Args: rows。
    """
    found: dict[str, dict[str, str]] = {}
    for row in rows:
        columns = found.setdefault(str(row["TABLE_NAME"]), {})
        columns[str(row["COLUMN_NAME"])] = str(row["DATA_TYPE"])
    return found
