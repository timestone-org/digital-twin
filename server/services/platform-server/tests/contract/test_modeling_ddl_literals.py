"""验证建模建表迁移字面量与当前常量定义的契约一致性。"""

import importlib.util
import re
from pathlib import Path
from types import ModuleType

import pytest

from platform_server.apps.modeling.operators import SERVING_CHANNELS as OPS
from platform_server.apps.modeling.protocols import (
    ACTIVE_RUN_STATUSES,
    MODEL_TASKS,
    NODE_RUN_STATUSES,
    RUN_STATUSES,
    RUN_TRIGGERS,
    SERVING_CHANNELS,
    TRAINED_MODEL_TASKS,
    sql_values,
)

# 迁移版本脚本目录
VERSIONS = Path(__file__).resolve().parents[2] / "migrations" / "versions"
PATTERN = "*add_modeling_tables.py"  # 建表迁移文件匹配模式


def _migration(pattern: str = PATTERN) -> ModuleType:
    """加载匹配模式的迁移模块以便校验字面量。Args: pattern。"""
    matches = sorted(VERSIONS.glob(pattern))
    assert len(matches) == 1
    spec = importlib.util.spec_from_file_location("modeling_ddl", matches[0])
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_run_statuses_match() -> None:
    """运行状态集合两侧逐字相等。"""
    assert sql_values(RUN_STATUSES) == _migration().RUN_STATUSES


def test_active_run_statuses_match() -> None:
    """验证活跃运行状态集合与迁移字面量一致。"""
    assert sql_values(ACTIVE_RUN_STATUSES) == _migration().ACTIVE_RUN_STATUSES


def test_node_run_statuses_match() -> None:
    """验证节点运行状态集合与迁移字面量一致。"""
    assert sql_values(NODE_RUN_STATUSES) == _migration().NODE_RUN_STATUSES


class DdlRecorder:
    """记录迁移执行语句的轻量桩对象。"""

    def __init__(self) -> None:
        """初始化空语句记录列表。"""
        self.statements: list[str] = []

    def execute(self, statement: object) -> None:
        """记录待执行的迁移语句。Args: statement。"""
        self.statements.append(str(statement))

    def add_column(self, *_args: object, **_keywords: object) -> None:
        """忽略新增列操作的空桩方法。Args: _args, _keywords。"""
        return None  # noqa: RET501  # 空桩方法返回 None

    def drop_constraint(self, *_args: object, **_keywords: object) -> None:
        """忽略删除约束操作的空桩方法。Args: _args, _keywords。"""
        return None  # noqa: RET501  # 空桩方法返回 None

    def create_table(self, *_args: object, **_keywords: object) -> None:
        """忽略建表操作的空桩方法。Args: _args, _keywords。"""
        return None  # noqa: RET501  # 空桩方法返回 None


def test_run_triggers_match(monkeypatch: pytest.MonkeyPatch) -> None:
    """验证运行触发来源约束与常量集合一致。Args: monkeypatch。"""
    assert _migration().RUN_TRIGGERS == "'api', 'manual'"
    migration = _migration("*modeling_workflow_20261103.py")
    operations = DdlRecorder()
    monkeypatch.setattr(migration, "op", operations)
    migration.upgrade()
    checks = [
        match.group(1)
        for statement in operations.statements
        if (match := re.search(r"CHECK \(trigger IN \((.*?)\)\)", statement))
    ]
    assert checks == [sql_values(RUN_TRIGGERS)]


def test_model_tasks_match() -> None:
    """任务类型两侧相等。"""
    assert (
        sql_values(TRAINED_MODEL_TASKS)
        == _migration("*add_rule_calculation_model_task.py").MODEL_TASKS
    )


def test_rule_task_is_isolated_from_legacy_version_table() -> None:
    """验证规则计算任务类型与训练任务集合保持隔离。"""
    assert set(MODEL_TASKS) == {*TRAINED_MODEL_TASKS, "rule_calculation"}
    assert (
        _migration("*add_rule_calculation_model_task.py").RULE_TASK
        == "rule_calculation"
    )


def test_serving_channels_match_the_migration() -> None:
    """验证可服务通道集合与迁移字面量一致。"""
    assert sql_values(SERVING_CHANNELS) == _migration().SERVING_CHANNELS


def test_serving_channels_match_the_operator_contract() -> None:
    """验证可服务通道集合与算子契约一致。"""
    assert set(SERVING_CHANNELS) == set(OPS)
