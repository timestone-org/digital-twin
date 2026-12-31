#!/usr/bin/env python3
"""服务依赖自洽检查闸。

按各服务自身声明的依赖进行隔离安装，并验证其全部模块均可成功导入。
"""

from __future__ import annotations

import os
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from ci_scope import selected_service

from _report import GateError, Violation, main, service_dirs

SERVER = Path(__file__).resolve().parents[2] / "server"  # 后端工作区根目录。
INSTALL_TIMEOUT_S = 600  # 依赖导出与安装超时秒数。
IMPORT_TIMEOUT_S = 120  # 整包导入检查超时秒数。
MAX_WORKERS = 7  # 服务并行检查最大工作数。

# 在隔离环境内导入目标包全部子模块的脚本模板。
_IMPORT_ALL = """
import importlib, pkgutil, sys
package = importlib.import_module({package!r})
failed = []
for info in pkgutil.walk_packages(package.__path__, package.__name__ + "."):
    try:
        importlib.import_module(info.name)
    except Exception as error:
        failed.append(f"{{info.name}}: {{type(error).__name__}}: {{error}}")
if failed:
    sys.stderr.write("\\n".join(failed))
    raise SystemExit(1)
"""


def _probe(*args: str, timeout_s: int) -> tuple[int, str]:
    """在后端目录执行命令并返回退出码与对应输出流内容。

    Args: *args, timeout_s。
    """
    try:
        result = subprocess.run(
            args,
            capture_output=True,
            text=True,
            timeout=timeout_s,
            check=False,
            cwd=SERVER,
            env={**os.environ, "NO_COLOR": "1"},
        )
    except (OSError, subprocess.TimeoutExpired) as error:
        raise GateError(f"{' '.join(args[:2])} 无法完成：{error}") from error
    output = (
        result.stdout
        if result.returncode == 0
        else (result.stderr or result.stdout)
    )
    return result.returncode, output.strip()


def _must(*args: str, timeout_s: int, doing: str) -> str:
    """执行必须成功的命令并返回标准输出，失败时抛出闸门异常。

    Args: *args, timeout_s, doing。
    """
    code, output = _probe(*args, timeout_s=timeout_s)
    if code != 0:
        raise GateError(f"{doing}失败：{output[:300]}")
    return output


def _packages_of(service: Path) -> list[str]:
    """列出服务源码目录下的全部顶层包名。

    Args: service。
    """
    src = service / "src"
    if not src.is_dir():
        return []
    return sorted(
        path.name
        for path in src.iterdir()
        if path.is_dir() and not path.name.startswith("_")
    )


def _install_isolated(service_name: str, venv: Path) -> None:
    """在指定空虚拟环境中安装该服务声明的依赖。

    Args: service_name, venv。
    """
    _must("uv", "venv", str(venv), timeout_s=INSTALL_TIMEOUT_S, doing="建 venv")
    exported = _must(
        "uv",
        "export",
        "--package",
        service_name,
        "--frozen",
        "--no-dev",
        "--format",
        "requirements-txt",
        timeout_s=INSTALL_TIMEOUT_S,
        doing=f"导出 {service_name} 的依赖",
    )
    requirements = venv.parent / f"{service_name}.txt"
    requirements.write_text(exported, encoding="utf-8")
    _must(
        "uv",
        "pip",
        "install",
        "--python",
        str(venv / "bin" / "python"),
        "--requirement",
        str(requirements),
        "--quiet",
        timeout_s=INSTALL_TIMEOUT_S,
        doing=f"按 {service_name} 的声明安装",
    )


def check_command_stream_contract() -> list[Violation]:
    """校验成功命令的标准输出不会被错误输出中的警告污染。"""
    program = (
        'import sys; print("dependency==1"); print("warning", file=sys.stderr)'
    )
    code, output = _probe(sys.executable, "-c", program, timeout_s=5)
    if code == 0 and output == "dependency==1":
        return []
    return [
        Violation(
            "命令标准输出与诊断必须分开",
            "check_service_deps",
            "stderr 警告被当成了依赖清单",
        )
    ]


def _check_service(service: Path) -> list[Violation]:
    """在隔离环境中校验单个服务的全部模块能否正常导入。

    Args: service。
    """
    packages = _packages_of(service)
    if not packages:
        return []
    found: list[Violation] = []
    with tempfile.TemporaryDirectory() as workspace:
        venv = Path(workspace) / "venv"
        _install_isolated(service.name, venv)
        python = venv / "bin" / "python"
        for package in packages:
            code, output = _probe(
                str(python),
                "-c",
                _IMPORT_ALL.format(package=package),
                timeout_s=IMPORT_TIMEOUT_S,
            )
            if code == 0:
                continue
            found.append(
                Violation(
                    "服务用了自己没声明的依赖",
                    f"{service.name}/{package}",
                    output.splitlines()[0][:160],
                )
            )
    return found


def check_services_declare_what_they_import() -> list[Violation]:
    """校验选中服务按自身依赖声明安装后可导入全部模块。"""
    targets = [
        service for service in service_dirs() if selected_service(service.name)
    ]
    if not targets:
        return []
    workers = min(MAX_WORKERS, len(targets), os.cpu_count() or 1)
    if workers <= 1:
        return [item for service in targets for item in _check_service(service)]
    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(_check_service, targets))
    return [item for batch in results for item in batch]


CHECKS = (  # 本闸执行的全部检查项。
    check_command_stream_contract,
    check_services_declare_what_they_import,
)


if __name__ == "__main__":
    raise SystemExit(main("服务依赖自洽检查", CHECKS))
