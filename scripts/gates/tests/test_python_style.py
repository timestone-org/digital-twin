"""校验迁移与业务函数行数闸的范围及存量基线规则。"""

import json
from collections.abc import Callable
from pathlib import Path
from textwrap import indent

import check_python_style as gate
import pytest

import _report

# 存量迁移示例文件路径
REVISION = "server/services/platform-server/migrations/versions/first.py"
LIMIT = gate.MAX_FUNCTION_LINES  # 单个函数默认行数上限


@pytest.fixture
def write_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[[str, str], None]:
    """初始化带历史额度基线的临时目录并返回写文件函数。

    Args: tmp_path, monkeypatch。
    """
    baseline = tmp_path / "baseline.json"
    baseline.write_text(
        json.dumps({REVISION: {"upgrade": LIMIT + 8}}), encoding="utf-8"
    )
    monkeypatch.setattr(_report, "ROOT", tmp_path)
    monkeypatch.setattr(_report, "SERVICES", tmp_path / "server" / "services")
    monkeypatch.setattr(gate, "MIGRATION_LENGTH_BASELINE", baseline)

    def write(path: str, source: str) -> None:
        """向临时目录写入指定路径的迁移文件内容。

        Args: path, source。
        """
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source, encoding="utf-8")

    return write


def _function(name: str, lines: int) -> str:
    """生成指定名称与行数的测试函数源码。

    Args: name, lines。
    """
    return f"def {name}() -> None:\n" + "    pass\n" * (lines - 1)


@pytest.mark.parametrize("lines", [LIMIT, LIMIT + 4, LIMIT + 8])
def test_historical_function_can_shrink(
    write_migration: Callable[[str, str], None], lines: int
) -> None:
    """验证存量超限函数保持额度内或缩减时通过检查。

    Args: write_migration, lines。
    """
    write_migration(REVISION, _function("upgrade", lines))

    assert gate.check_migration_function_length() == []


def test_historical_function_cannot_grow(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证存量超限函数继续增长时触发违规。

    Args: write_migration。
    """
    write_migration(REVISION, _function("upgrade", LIMIT + 9))

    violations = gate.check_migration_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (f"{REVISION}:1", f"upgrade 有 {LIMIT + 9} 行，上限为 {LIMIT + 8} 行")
    ]


def test_a_new_file_cannot_reuse_a_historical_allowance(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证新迁移文件不能复用既有文件的历史额度。

    Args: write_migration。
    """
    second = REVISION.replace("first.py", "second.py")
    write_migration(second, _function("upgrade", LIMIT + 1))

    violations = gate.check_migration_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (f"{second}:1", f"upgrade 有 {LIMIT + 1} 行，上限为 {LIMIT} 行")
    ]


def test_new_function_in_historical_file_uses_normal_limit(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证历史文件中新增的其他函数仍执行默认行数上限。

    Args: write_migration。
    """
    write_migration(
        REVISION,
        _function("upgrade", LIMIT + 8)
        + "\n\n"
        + _function("helper", LIMIT + 1),
    )

    violations = gate.check_migration_function_length()

    assert [item.detail for item in violations] == [
        f"helper 有 {LIMIT + 1} 行，上限为 {LIMIT} 行"
    ]


def test_historical_allowance_applies_to_only_one_definition(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证同名历史额度仅适用于单个函数定义。

    Args: write_migration。
    """
    write_migration(
        REVISION,
        _function("upgrade", LIMIT + 8)
        + "\n\n"
        + _function("upgrade", LIMIT + 1),
    )

    violations = gate.check_migration_function_length()

    assert [item.detail for item in violations] == [
        f"upgrade 有 {LIMIT + 1} 行，上限为 {LIMIT} 行"
    ]


def test_class_method_cannot_reuse_a_top_level_allowance(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证同名类方法不能复用顶层函数的历史额度。

    Args: write_migration。
    """
    method = indent(_function("upgrade", LIMIT + 1), "    ")
    write_migration(
        REVISION,
        "class Helpers:\n" + method + "\n\n" + _function("upgrade", LIMIT + 8),
    )

    violations = gate.check_migration_function_length()

    assert [item.detail for item in violations] == [
        f"upgrade 有 {LIMIT + 1} 行，上限为 {LIMIT} 行"
    ]


def test_migration_environment_has_the_same_limit(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证迁移环境文件同样受函数行数上限约束。

    Args: write_migration。
    """
    env_path = REVISION.replace("versions/first.py", "env.py")
    write_migration(env_path, _function("bootstrap", LIMIT + 1))

    violations = gate.check_migration_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (f"{env_path}:1", f"bootstrap 有 {LIMIT + 1} 行，上限为 {LIMIT} 行")
    ]


def test_an_unparseable_migration_reports_a_violation(
    write_migration: Callable[[str, str], None],
) -> None:
    """验证语法损坏的迁移文件会报告违规。

    Args: write_migration。
    """
    write_migration(REVISION, "def upgrade(\n")

    violations = gate.check_migration_function_length()

    assert [(item.where, item.rule) for item in violations] == [
        (REVISION, "迁移文件无法解析")
    ]


def test_function_length_applies_to_production_code_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证函数行数上限仅约束业务与脚本代码，不限制测试目录。

    Args: tmp_path, monkeypatch。
    """
    monkeypatch.setattr(_report, "ROOT", tmp_path)
    monkeypatch.setattr(_report, "SERVER", tmp_path / "server")
    monkeypatch.setattr(_report, "SERVICES", tmp_path / "server" / "services")

    def write(rel: str, source: str) -> None:
        """向临时仓库写入指定相对路径的 Python 源码。

        Args: rel, source。
        """
        file = tmp_path / rel
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source, encoding="utf-8")

    write("server/lib/src/lib/sample.py", _function("too_long", LIMIT + 1))
    write(
        "server/lib/src/lib/route.py",
        "@router.get('/x')\n"
        + _function("long_route", gate.MAX_ROUTE_LINES + 1),
    )
    write(
        "server/lib/tests/test_long.py",
        _function("test_long_case", LIMIT + 30),
    )
    write(
        "server/domain/demo/tests/test_domain.py",
        _function("test_domain_case", LIMIT + 30),
    )
    write(
        "scripts/gates/tests/test_gate.py",
        _function("test_gate_case", LIMIT + 30),
    )

    violations = gate.check_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (
            "server/lib/src/lib/route.py:2",
            f"long_route 有 {gate.MAX_ROUTE_LINES + 1} 行",
        ),
        (
            "server/lib/src/lib/sample.py:1",
            f"too_long 有 {LIMIT + 1} 行",
        ),
    ]
