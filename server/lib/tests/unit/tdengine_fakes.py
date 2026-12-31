"""提供 TDengine 异步客户端单元测试使用的可编程连接、结果集与驱动假件。"""

from __future__ import annotations

import threading
from collections.abc import Iterator, Sequence

from lib.db import TdengineValueKind


class FakeField:
    """模拟驱动查询结果集的单个列元数据对象。"""

    def __init__(self, column_name: str) -> None:
        """初始化假列元数据。Args: column_name。"""
        self._column_name = column_name

    def name(self) -> str:
        """返回模拟列名。"""
        return self._column_name


class FakeResult:
    """模拟驱动查询返回的可迭代结果集对象。"""

    def __init__(
        self, columns: Sequence[str], rows: Sequence[tuple[object, ...]]
    ) -> None:
        """初始化假结果集。Args: columns, rows。"""
        self._fields = tuple(FakeField(name) for name in columns)
        self._rows = tuple(rows)

    @property
    def fields(self) -> Sequence[FakeField]:
        """返回列元数据序列。"""
        return self._fields

    def __iter__(self) -> Iterator[Sequence[object]]:
        """迭代产出所有模拟结果行。"""
        return iter(self._rows)


class FakeStmt2:
    """模拟支持预编译复用与故障注入的 STMT2 语句句柄。"""

    def __init__(self, owner: FakeConnection) -> None:
        """初始化 STMT2 假句柄。Args: owner。"""
        self._owner = owner
        self.prepare_calls = 0
        self.bound_batches: list[list[object]] = []
        self.is_closed = False

    def prepare(self, sql: str) -> None:
        """记录预编译语句并按需注入异常。Args: sql。"""
        self.prepare_calls += 1
        if self._owner.stmt2_prepare_error is not None:
            raise self._owner.stmt2_prepare_error

    def bind(self, params: Sequence[object]) -> None:
        """记录绑定参数批次并按需注入异常。Args: params。"""
        if self._owner.stmt2_bind_error is not None:
            raise self._owner.stmt2_bind_error
        self.bound_batches.append(list(params))

    def execute(self) -> int:
        """返回预设影响行数或抛出注入异常。"""
        if self._owner.stmt2_execute_error is not None:
            raise self._owner.stmt2_execute_error
        return self._owner.stmt2_affected

    def close(self) -> None:
        """标记句柄已关闭并在配置时模拟关闭异常。"""
        self.is_closed = True
        if self._owner.is_close_failing:
            raise RuntimeError("close failed")


class FakeConnection:
    """模拟支持读写响应、阻塞同步与异常注入的底层物理连接。"""

    def __init__(
        self,
        *,
        query_outcomes: list[object] | None = None,
        execute_outcomes: list[object] | None = None,
        stmt2_affected: int = 1,
        is_close_failing: bool = False,
        gate: threading.Event | None = None,
        entered: threading.Event | None = None,
    ) -> None:
        """初始化假连接。

        Args: query_outcomes, execute_outcomes, stmt2_affected,
            is_close_failing, gate, entered。
        """
        self._query_outcomes = list(query_outcomes or [])
        self._execute_outcomes = list(execute_outcomes or [])
        self.stmt2_affected = stmt2_affected
        self.is_close_failing = is_close_failing
        self._gate = gate
        self._entered = entered
        self.stmt2_prepare_error: Exception | None = None
        self.stmt2_bind_error: Exception | None = None
        self.stmt2_execute_error: Exception | None = None
        self.statements: list[FakeStmt2] = []
        self.is_closed = False
        self.closed_event = threading.Event()

    def _wait_if_gated(self) -> None:
        """在测试门控启用时上报进入信号并等待放行。"""
        if self._entered is not None:
            self._entered.set()
        if self._gate is not None:
            self._gate.wait(timeout=5.0)

    def query(self, sql: str) -> FakeResult:
        """执行模拟查询并按队列顺序产出结果或抛出异常。Args: sql。"""
        self._wait_if_gated()
        if not self._query_outcomes:
            return FakeResult(("ok",), ((1,),))
        outcome = self._query_outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        assert isinstance(outcome, FakeResult)
        return outcome

    def execute(self, sql: str) -> int:
        """执行模拟写语句并按队列顺序返回影响行数或抛出异常。Args: sql。"""
        self._wait_if_gated()
        if not self._execute_outcomes:
            return 1
        outcome = self._execute_outcomes.pop(0)
        if isinstance(outcome, BaseException):
            raise outcome
        assert isinstance(outcome, int)
        return outcome

    def stmt2_statement(self) -> FakeStmt2:
        """创建并登记一条模拟 STMT2 预编译句柄。"""
        statement = FakeStmt2(self)
        self.statements.append(statement)
        return statement

    def close(self) -> None:
        """标记连接已关闭并通知等待方。"""
        self.is_closed = True
        self.closed_event.set()
        if self.is_close_failing:
            raise RuntimeError("close failed")


class FakeDriver:
    """模拟符合 TdengineDriverProtocol 的可编程假驱动。"""

    def __init__(
        self,
        connections: Sequence[object] = (),
        *,
        is_tag_failing: bool = False,
    ) -> None:
        """初始化假驱动及其待分配连接队列。

        Args: connections, is_tag_failing。
        """
        self._queue: list[object] = list(connections)
        self._is_tag_failing = is_tag_failing
        self.connect_dsns: list[str] = []
        self.created: list[FakeConnection] = []
        self._lock = threading.Lock()

    def connect(self, dsn: str) -> FakeConnection:
        """按预设队列分配连接或抛出建连异常。Args: dsn。"""
        with self._lock:
            self.connect_dsns.append(dsn)
            if self._queue:
                item = self._queue.pop(0)
                if isinstance(item, BaseException):
                    raise item
                assert isinstance(item, FakeConnection)
                self.created.append(item)
                return item
            connection = FakeConnection()
            self.created.append(connection)
            return connection

    def build_tag(self, kind: TdengineValueKind, value: object) -> object:
        """返回结构化标签元组或在注入故障时抛出 ValueError。

        Args: kind, value。
        """
        if self._is_tag_failing:
            raise ValueError("bad tag")
        return ("tag", kind, value)

    def build_column(
        self, kind: TdengineValueKind, values: Sequence[object]
    ) -> object:
        """返回结构化列元组。Args: kind, values。"""
        return ("col", kind, tuple(values))

    def build_bind_param(
        self,
        *,
        table_name: str | None,
        tags: Sequence[object] | None,
        columns: Sequence[object],
    ) -> object:
        """返回结构化绑定参数字典。Args: table_name, tags, columns。"""
        return {
            "table_name": table_name,
            "tags": None if tags is None else tuple(tags),
            "columns": tuple(columns),
        }
