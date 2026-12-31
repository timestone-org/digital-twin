"""建模结构迁移与可续跑并发索引的阶段边界。"""

import ast
import importlib.util
from contextlib import nullcontext
from pathlib import Path

import pytest
from alembic.config import Config
from alembic.script import ScriptDirectory

SERVICE = Path(__file__).resolve().parents[2]  # 平台服务根目录
VERSIONS = SERVICE / "migrations" / "versions"  # 迁移脚本版本目录
STRUCTURES = (  # 结构变更阶段迁移版本
    "modeling_management_20261030",
    "modeling_commands_20261030",
    "modeling_workflow_20261103",
    "modeling_template_src_20261105",
)
INDEXES = (  # 并发索引阶段迁移版本
    "modeling_management_idx_20261030",
    "modeling_commands_idx_20261030",
    "modeling_workflow_idx_20261103",
)
POINT_REFERENCE_INDEX = "dataset_point_ref_idx_20261121"  # 点位引用索引版本
COMMAND_ORIGIN = "modeling_cmd_origin_20261121"  # 命令来源列扩展版本


def migration_path(revision: str) -> Path:
    """查找指定迁移版本对应的脚本路径。Args: revision。"""
    matches = list(VERSIONS.glob(f"*-{revision}*.py"))
    assert len(matches) == 1, f"revision {revision} 必须恰有一个源文件"
    return matches[0]


def load_migration(revision: str):
    """加载指定迁移版本模块。Args: revision。"""
    spec = importlib.util.spec_from_file_location(
        revision, migration_path(revision)
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def test_index_failure_keeps_a_completed_structure_revision_to_resume_from():
    """验证索引失败前已完成的结构迁移版本链可续跑。"""
    scripts = ScriptDirectory.from_config(Config(str(SERVICE / "alembic.ini")))
    chain = (
        ("modeling_management_20261030", "f02b841ac356"),
        ("modeling_management_idx_20261030", "modeling_management_20261030"),
        ("modeling_commands_20261030", "modeling_management_idx_20261030"),
        ("modeling_commands_idx_20261030", "modeling_commands_20261030"),
        ("modeling_workflow_20261103", "modeling_commands_idx_20261030"),
        ("modeling_workflow_idx_20261103", "modeling_workflow_20261103"),
        ("modeling_template_src_20261105", "modeling_workflow_idx_20261103"),
    )
    for revision, predecessor in chain:
        script = scripts.get_revision(revision)
        assert script is not None
        assert script.down_revision == predecessor
    heads = scripts.get_heads()
    assert len(heads) == 1
    ancestry = {
        script.revision
        for script in scripts.iterate_revisions(heads[0], "base")
    }
    assert STRUCTURES[-1] in ancestry
    assert POINT_REFERENCE_INDEX in ancestry
    assert COMMAND_ORIGIN in ancestry
    point_index = scripts.get_revision(POINT_REFERENCE_INDEX)
    assert point_index is not None
    assert point_index.down_revision == STRUCTURES[-1]


@pytest.mark.parametrize("revision", STRUCTURES)
def test_structure_revision_has_no_nontransactional_index_phase(revision):
    """验证结构迁移不包含非事务索引操作。Args: revision。"""
    tree = ast.parse(migration_path(revision).read_text(encoding="utf-8"))
    operations = {
        node.func.attr
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
    }
    assert not operations & {"autocommit_block", "create_index", "drop_index"}


@pytest.mark.parametrize("revision", INDEXES)
def test_index_revision_only_changes_indexes_and_replaces_invalid_ones(
    revision,
):
    """验证索引迁移仅变更索引且支持并发重建。Args: revision。"""
    tree = ast.parse(migration_path(revision).read_text(encoding="utf-8"))
    calls = [
        node
        for node in ast.walk(tree)
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute)
    ]
    forbidden = {"create_table", "add_column", "drop_column", "drop_table"}
    assert not {node.func.attr for node in calls} & forbidden
    index_calls = [
        node
        for node in calls
        if node.func.attr in {"create_index", "drop_index"}
    ]
    assert index_calls
    for node in index_calls:
        keywords = {item.arg: item.value for item in node.keywords}
        assert ast.literal_eval(keywords["postgresql_concurrently"]) is True
        if node.func.attr == "drop_index":
            assert ast.literal_eval(keywords["if_exists"]) is True


class InterruptedIndexOperations:
    """模拟索引构建中断与重试的迁移操作桩对象。"""

    def __init__(self, fail_at: int):
        """初始化中断阈值与索引状态记录。Args: fail_at。"""
        self.fail_at = fail_at
        self.created = 0
        self.indexes: dict[str, bool] = {}

    def execute(self, _statement):
        """忽略执行语句的空桩方法。Args: _statement。"""
        return None  # noqa: RET501  # 空桩方法返回 None

    def get_context(self):
        """返回自身作为迁移上下文桩对象。"""
        return self

    def autocommit_block(self):
        """返回空的自动提交上下文管理器。"""
        return nullcontext()

    def drop_index(self, name, **_keywords):
        """移除已记录的指定索引。Args: name, _keywords。"""
        self.indexes.pop(name, None)

    def create_index(self, name, _table, _columns, **_keywords):
        """模拟创建索引并在指定次数触发中断。

        Args: name, _table, _columns, _keywords。
        """
        self.created += 1
        self.indexes[name] = False
        if self.created == self.fail_at:
            raise RuntimeError("index build interrupted")
        self.indexes[name] = True


@pytest.mark.parametrize(
    ("revision", "fail_at", "expected_count"),
    [(INDEXES[0], 2, 10), (INDEXES[1], 1, 1), (INDEXES[2], 2, 4)],
    ids=["management-indexes", "command-index", "workflow-indexes"],
)
def test_interrupted_index_phase_can_be_invoked_again(
    monkeypatch, revision, fail_at, expected_count
):
    """验证中断后的索引迁移重新执行可完成全部索引。

    Args: monkeypatch, revision, fail_at, expected_count。
    """
    migration = load_migration(revision)
    operations = InterruptedIndexOperations(fail_at)
    monkeypatch.setattr(migration, "op", operations)
    with pytest.raises(RuntimeError, match="index build interrupted"):
        migration.upgrade()
    assert False in operations.indexes.values()
    migration.upgrade()
    assert len(operations.indexes) == expected_count
    assert all(operations.indexes.values())


def test_command_origin_is_an_additive_nullable_column():
    """验证命令来源字段以可空新增列方式扩展。"""
    tree = ast.parse(migration_path(COMMAND_ORIGIN).read_text(encoding="utf-8"))
    upgrade = next(
        item
        for item in tree.body
        if isinstance(item, ast.FunctionDef) and item.name == "upgrade"
    )
    calls = [
        ast.unparse(item.func)
        for item in ast.walk(upgrade)
        if isinstance(item, ast.Call)
    ]
    assert calls.count("op.add_column") == 1
    assert "op.drop_column" not in calls
    assert "requested_operation" in ast.unparse(upgrade)
    assert "nullable=True" in ast.unparse(upgrade)
