"""现场服务按实际入口顺序在全新解释器中导入。"""

import subprocess
import sys

import pytest


@pytest.mark.parametrize("role", ["app", "worker", "publisher"])
def test_platform_role_can_cold_start(role: str) -> None:
    """启动服务前不预加载其他运行角色。Args: role。"""
    subprocess.run(
        [sys.executable, "-c", f"import platform_server.{role}"],
        check=True,
        timeout=60,
    )
