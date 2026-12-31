"""采集表迁移在不安装现场驱动的部署环境中仍可加载。"""

import sys
from io import StringIO
from pathlib import Path

import pytest
from alembic import command
from alembic.config import Config


def test_collector_migration_only_requires_database(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    """验证采集服务迁移仅依赖数据库配置即可生成版本指令。

    Args: monkeypatch, tmp_path。
    """
    for module in tuple(sys.modules):
        if module.startswith("collector_server."):
            monkeypatch.delitem(sys.modules, module)
    for driver in ("asyncua", "pymodbus"):
        monkeypatch.setitem(sys.modules, driver, None)
    monkeypatch.chdir(tmp_path)
    for field in ("HOST", "USER", "PASSWORD", "DB"):
        monkeypatch.setenv(f"COLLECT_POSTGRES_{field}", "offline")
    location = Path(__file__).resolve().parents[2] / "services/collector-server"
    output = StringIO()
    config = Config(output_buffer=output)
    config.set_main_option("script_location", str(location / "migrations"))
    command.ensure_version(config, sql=True)
    assert "collect.alembic_version" in output.getvalue()
