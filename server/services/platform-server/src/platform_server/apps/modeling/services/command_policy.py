"""建模写命令的稳定操作名、作用域、权限与请求指纹。"""

import hashlib
import json
import uuid
from dataclasses import dataclass

from pydantic import TypeAdapter

from lib.errors import ValidationFailed
from platform_server.apps.modeling.catalog import (
    MODELING_MANAGE,
    MODELING_PUBLISH,
    MODELING_RUN,
)
from platform_server.apps.modeling.schemas.command import CommandOperation

# 建模命令操作名校验器
_OPERATIONS: TypeAdapter[CommandOperation] = TypeAdapter(CommandOperation)
MAX_IDEMPOTENCY_KEY_LENGTH = 256  # 幂等键最大长度
_UNSCOPED = frozenset(  # 不绑定具体资源的操作集合
    {
        "import_pipeline",
        "create_instance",
        "publish_version",
        "create_deployment",
        "create_model_folder",
        "create_pipeline_folder",
        "move_pipelines",
    }
)
_RUN_OPERATIONS = frozenset(  # 运行权限覆盖的操作集合
    {
        "create_instance",
        "configure_instance",
        "train_instance",
        "run_pipeline",
        "archive_instance",
        "restore_instance",
        "cancel_run",
    }
)
_CREATING = frozenset(  # 创建类操作集合
    {
        "import_pipeline",
        "create_instance",
        "publish_version",
        "deploy_instance",
        "create_deployment",
        "create_workflow_from_template",
        "create_model_folder",
        "create_pipeline_folder",
    }
)
_DELETING = frozenset(  # 删除类操作集合
    {
        "retire_version",
        "delete_deployment",
        "delete_run",
        "delete_pipeline",
        "delete_pipeline_folder",
    }
)


@dataclass(frozen=True)
class Operation:
    """表示建模写命令的操作类型与目标资源。"""

    name: CommandOperation
    resource_id: uuid.UUID | None

    @property
    def scope(self) -> str:
        """返回命令用于幂等隔离的作用域标识。"""
        suffix = f".{self.resource_id}" if self.resource_id else ""
        reservation = (
            "train_instance" if self.name == "run_pipeline" else self.name
        )
        return f"modeling.{reservation}{suffix}"

    @property
    def permission(self) -> str:
        """返回执行该操作所需的权限码。"""
        if self.name in {
            "import_pipeline",
            "create_workflow_from_template",
            "delete_pipeline",
            "create_pipeline_folder",
            "rename_pipeline_folder",
            "delete_pipeline_folder",
            "move_pipelines",
        }:
            return MODELING_MANAGE
        return (
            MODELING_RUN if self.name in _RUN_OPERATIONS else MODELING_PUBLISH
        )

    @property
    def http_status(self) -> int:
        """返回该操作成功时的 HTTP 状态码。"""
        if self.name in _CREATING:
            return 201
        if self.name in _DELETING:
            return 204
        return 202 if self.name in {"run_pipeline", "train_instance"} else 200


def choose_operation(
    name: CommandOperation, resource_id: uuid.UUID | None
) -> Operation:
    """校验操作的资源身份；Args: name, resource_id。"""
    if (name in _UNSCOPED) != (resource_id is None):
        raise ValidationFailed("此操作的 resource_id 与操作范围不匹配")
    return Operation(name, resource_id)


def parse_scope(scope: str) -> Operation:
    """解析内部写入口的稳定作用域；Args: scope。"""
    prefix, _, remainder = scope.partition(".")
    name, _, resource = remainder.partition(".")
    if prefix != "modeling":
        raise ValidationFailed("无法识别的建模命令")
    try:
        operation = _OPERATIONS.validate_python(name)
        resource_id = uuid.UUID(resource) if resource else None
    except ValueError as error:
        raise ValidationFailed("无法识别的建模命令") from error
    return choose_operation(operation, resource_id)


def hash_key(key: str) -> str:
    """校验幂等键并返回其哈希摘要。Args: key。"""
    if (
        not key
        or len(key) > MAX_IDEMPOTENCY_KEY_LENGTH
        or not key.isascii()
        or not key.isprintable()
    ):
        raise ValidationFailed("Idempotency-Key 须为 1–256 个可打印 ASCII 字符")
    return hashlib.sha256(key.encode("utf-8")).hexdigest()


def fingerprint(
    method: str, path: str, body: bytes, operator: str | None
) -> str:
    """固定语义相同的 JSON 请求指纹；Args: method, path, body, operator。"""
    try:
        payload: object = json.loads(body) if body else None
        canonical = json.dumps(
            [method, path, payload, operator],
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=True,
            allow_nan=False,
        )
    except (ValueError, UnicodeError) as error:
        raise ValidationFailed("请求必须是有效 JSON") from error
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()
