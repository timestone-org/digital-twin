"""迁移函数长度闸覆盖新函数和超限存量。"""

import json
from collections.abc import Callable
from pathlib import Path
from textwrap import indent

import check_python_style as gate
import pytest

import _report

REVISION = "server/services/platform-server/migrations/versions/first.py"


@pytest.fixture
def write_migration(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> Callable[[str, str], None]:
    baseline = tmp_path / "baseline.json"
    baseline.write_text(
        json.dumps({REVISION: {"upgrade": 58}}), encoding="utf-8"
    )
    monkeypatch.setattr(_report, "ROOT", tmp_path)
    monkeypatch.setattr(_report, "SERVICES", tmp_path / "server" / "services")
    monkeypatch.setattr(gate, "MIGRATION_LENGTH_BASELINE", baseline)

    def write(path: str, source: str) -> None:
        file = tmp_path / path
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_text(source, encoding="utf-8")

    return write


def _function(name: str, lines: int) -> str:
    return f"def {name}() -> None:\n" + "    pass\n" * (lines - 1)


@pytest.mark.parametrize("lines", [50, 54, 58])
def test_historical_function_can_shrink(
    write_migration: Callable[[str, str], None], lines: int
) -> None:
    write_migration(REVISION, _function("upgrade", lines))

    assert gate.check_migration_function_length() == []


def test_historical_function_cannot_grow(
    write_migration: Callable[[str, str], None],
) -> None:
    write_migration(REVISION, _function("upgrade", 59))

    violations = gate.check_migration_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (f"{REVISION}:1", "upgrade 有 59 行，上限为 58 行")
    ]


def test_a_new_file_cannot_reuse_a_historical_allowance(
    write_migration: Callable[[str, str], None],
) -> None:
    second = REVISION.replace("first.py", "second.py")
    write_migration(second, _function("upgrade", 51))

    violations = gate.check_migration_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (f"{second}:1", "upgrade 有 51 行，上限为 50 行")
    ]


def test_new_function_in_historical_file_uses_normal_limit(
    write_migration: Callable[[str, str], None],
) -> None:
    write_migration(
        REVISION,
        _function("upgrade", 58) + "\n\n" + _function("helper", 51),
    )

    violations = gate.check_migration_function_length()

    assert [item.detail for item in violations] == [
        "helper 有 51 行，上限为 50 行"
    ]


def test_historical_allowance_applies_to_only_one_definition(
    write_migration: Callable[[str, str], None],
) -> None:
    write_migration(
        REVISION,
        _function("upgrade", 58) + "\n\n" + _function("upgrade", 51),
    )

    violations = gate.check_migration_function_length()

    assert [item.detail for item in violations] == [
        "upgrade 有 51 行，上限为 50 行"
    ]


def test_class_method_cannot_reuse_a_top_level_allowance(
    write_migration: Callable[[str, str], None],
) -> None:
    method = indent(_function("upgrade", 51), "    ")
    write_migration(
        REVISION,
        "class Helpers:\n" + method + "\n\n" + _function("upgrade", 58),
    )

    violations = gate.check_migration_function_length()

    assert [item.detail for item in violations] == [
        "upgrade 有 51 行，上限为 50 行"
    ]


def test_migration_environment_has_the_same_limit(
    write_migration: Callable[[str, str], None],
) -> None:
    env_path = REVISION.replace("versions/first.py", "env.py")
    write_migration(env_path, _function("bootstrap", 51))

    violations = gate.check_migration_function_length()

    assert [(item.where, item.detail) for item in violations] == [
        (f"{env_path}:1", "bootstrap 有 51 行，上限为 50 行")
    ]


def test_an_unparseable_migration_reports_a_violation(
    write_migration: Callable[[str, str], None],
) -> None:
    write_migration(REVISION, "def upgrade(\n")

    violations = gate.check_migration_function_length()

    assert [(item.where, item.rule) for item in violations] == [
        (REVISION, "迁移文件无法解析")
    ]
