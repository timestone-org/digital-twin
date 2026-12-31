"""用示例配置展开 Compose，隔离本机环境和凭据。"""

from __future__ import annotations

import json
import os
import re
import subprocess
from collections.abc import Mapping
from pathlib import Path
from typing import cast

type JsonValue = str | int | float | bool | list[JsonValue] | JsonObject | None
type JsonObject = dict[str, JsonValue]

ROOT: Path = Path(__file__).resolve().parents[2]  # 仓库根目录
COMPOSE: Path = ROOT / "docker" / "compose.without_ai.yml"  # 无 AI 编排文件
BASE_COMPOSE: Path = ROOT / "docker" / "compose.yml"  # 基础编排文件
TEMPLATE: Path = ROOT / "docker" / "without_ai.env.example"  # 无 AI 示例环境
STORAGE_COMPOSE: Path = ROOT / "docker" / "compose.storage.yml"  # 存储栈编排
STORAGE_TEMPLATE: Path = ROOT / "docker" / "storage.env.example"  # 存储示例环境


def read_object(value: object) -> JsonObject:
    """收敛 Compose JSON 对象边界。Args: value。"""
    if not isinstance(value, dict):
        raise TypeError("Compose JSON 字段必须是对象")
    return cast(JsonObject, value)


def read_objects(value: JsonValue) -> list[JsonObject]:
    """读取 Compose 的对象集合。Args: value。"""
    if not isinstance(value, list):
        raise TypeError("Compose JSON 字段必须是数组")
    return [read_object(item) for item in value]


def _load_environment(template: Path) -> dict[str, str]:
    """只从指定示例与固定假值构造测试配置。Args: template。"""
    environment = {
        "PATH": os.environ.get("PATH", ""),
        "HOME": os.environ.get("HOME", ""),
    }
    for line in template.read_text(encoding="utf-8").splitlines():
        name, separator, value = line.strip().partition("=")
        if separator and re.fullmatch(r"[A-Z][A-Z0-9_]*", name):
            environment[name] = (
                value or "no-ai-compose-test-only-value-1234567890"
            )
    return environment


def render_compose(
    path: Path,
    *,
    profile: str | None = None,
    overrides: Mapping[str, str] | None = None,
    additional_files: tuple[Path, ...] = (),
) -> JsonObject:
    """用隔离环境展开配置，不连接 Docker daemon。

    Args: path, profile, overrides, additional_files。
    """
    command = [
        "docker",
        "compose",
        "--env-file",
        os.devnull,
        "--project-name",
        "no-ai-compose-contract",
        "-f",
        str(path),
    ]
    for additional_file in additional_files:
        command.extend(("-f", str(additional_file)))
    if profile is not None:
        command.extend(("--profile", profile))
    command.extend(("config", "--format", "json"))
    completed = subprocess.run(
        command,
        cwd=ROOT,
        env={
            **_load_environment(
                STORAGE_TEMPLATE if path == STORAGE_COMPOSE else TEMPLATE
            ),
            **(overrides or {}),
        },
        check=True,
        capture_output=True,
        text=True,
        timeout=30,
    )
    decoded: object = json.loads(completed.stdout)
    return read_object(decoded)


def read_service(config: JsonObject, name: str) -> JsonObject:
    """从展开后的配置读取指定服务定义。Args: config, name。"""
    return read_object(read_object(config.get("services")).get(name))


def read_environment(config: JsonObject, name: str) -> JsonObject:
    """从展开后的配置读取指定服务的环境变量映射。Args: config, name。"""
    return read_object(read_service(config, name).get("environment"))
