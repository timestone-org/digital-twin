"""提供回合内工具参数校验、元数据查询与可恢复失败封装能力。"""

import json
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from typing import Any, Protocol, cast

from jsonschema import Draft202012Validator
from jsonschema.exceptions import ValidationError
from referencing import Registry

from lib.errors import AppError
from llmcore.output.tool_text import format_tool_output
from llmcore.skills import SkillManifest
from llmcore.skills.access import (
    MAX_RESOURCE_CHARS,
    load_skill,
    read_skill_resource,
    selected_skill,
)
from llmcore.tools.ports import ServerToolRunner, UnknownTool
from llmcore.tools.shapes import ToolSpec

MAX_ARGUMENT_ISSUES = 5  # 单次校验最多返回的参数问题数
# 由执行器内置处理的元数据工具名称集合
_METADATA_TOOLS = frozenset(
    {"skills.load", "skills.read_resource", "tools.describe"}
)


class ToolExecutionError(RuntimeError):
    """携带结构化恢复建议的工具执行异常。"""


class SchemaValidator(Protocol):
    """定义结构化参数校验器协议。"""

    def iter_errors(self, instance: object) -> Iterator[ValidationError]:
        """迭代返回输入实例违反规则的校验错误。Args: instance。"""
        ...


def failure(
    code: str, message: str, next_action: str, *, execution: str = "not_started"
) -> ToolExecutionError:
    """构造带有恢复建议的工具执行异常。

    Args: code, message, next_action, execution。
    """
    return ToolExecutionError(
        json.dumps(
            {
                "ok": False,
                "code": code,
                "message": message,
                "execution": execution,
                "retryable": False,
                "next_action": next_action,
            },
            ensure_ascii=False,
        )
    )


ToolDescriber = Callable[[tuple[ToolSpec, ...], str], dict[str, object]]


def describe_tool(specs: tuple[ToolSpec, ...], name: str) -> dict[str, object]:
    """返回本轮指定工具的完整定义信息。Args: specs, name。"""
    spec = next((one for one in specs if one.name == name), None)
    if spec is None:
        raise ValueError("本轮没有这个工具，请从当前清单选择")
    return {
        "name": name,
        "description": spec.description,
        "input_schema": spec.parameters,
        "runs_on": spec.runs_on,
        "is_exclusive": spec.is_exclusive,
    }


@dataclass(frozen=True)
class ToolExecutor:
    """执行回合内工具调用并统一处理校验、预算与失败封装。"""

    specs: tuple[ToolSpec, ...]
    skills: tuple[SkillManifest, ...]
    run_tool: ServerToolRunner
    describe: ToolDescriber = describe_tool
    max_skill_chars: int = 0
    result_reserve_chars: int = 0

    async def run_with_budget(
        self, name: str, arguments: dict[str, Any], max_chars: int
    ) -> Any:
        """按输出字符预算执行工具并返回结果。

        Args: name, arguments, max_chars。
        """
        if name not in _METADATA_TOOLS:
            result = await self(name, arguments)
            if self.result_reserve_chars <= 0:
                return result
            return format_tool_output(
                result, max(1, max_chars - self.result_reserve_chars)
            )
        spec = self._require_spec(name)
        validate_arguments(spec, arguments)
        available = max(1, max_chars - self.result_reserve_chars)
        limit = min(self.max_skill_chars or available, available)
        _, encoded = await self._metadata(
            name, arguments, limit=limit, should_encode=True
        )
        return encoded

    async def __call__(self, name: str, arguments: dict[str, Any]) -> Any:
        """校验并执行指定的回合内工具调用。Args: name, arguments。"""
        spec = self._require_spec(name)
        validate_arguments(spec, arguments)
        if name in _METADATA_TOOLS:
            result, _ = await self._metadata(
                name,
                arguments,
                limit=self.max_skill_chars,
                should_encode=False,
            )
            return result
        return await self._dispatch(name, arguments)

    def _require_spec(self, name: str) -> ToolSpec:
        """查找本轮可用工具规格，未提供时抛出不可用异常。Args: name。"""
        spec = next((one for one in self.specs if one.name == name), None)
        if spec is None:
            raise failure(
                "tool_unavailable",
                "本轮未提供这个工具或权限不足",
                "从本轮工具清单选择可用工具。",
            )
        return spec

    async def _dispatch(self, name: str, arguments: dict[str, Any]) -> Any:
        """执行已通过参数校验的业务工具并映射异常。

        Args: name, arguments。
        """
        try:
            return await self.run_tool(name, arguments)
        except ToolExecutionError:
            raise
        except UnknownTool as error:
            raise failure(
                "invalid_arguments",
                str(error)[:600],
                "核对参数与本部署能力；用 tools.describe 查看完整输入定义。",
            ) from error
        except AppError as error:
            raise failure(
                "dependency_or_business_error",
                error.message[:600],
                "按提示核对权限、对象身份或依赖状态；写入结果未知时先读回核验。",
                execution="unknown",
            ) from error
        except Exception as error:
            raise failure(
                "tool_failed",
                f"{name} 调用失败（{type(error).__name__}）",
                "先读回核验目标状态；写操作结果未知时不要重复执行。"
                "只读请求可在依赖恢复后重新发起。",
                execution="unknown",
            ) from error

    async def _metadata(
        self,
        name: str,
        arguments: dict[str, Any],
        *,
        limit: int,
        should_encode: bool,
    ) -> tuple[object, str]:
        """处理内置元数据工具查询并按需执行单次序列化与预算校验。

        Args: name, arguments, limit, should_encode。
        """
        try:
            if name == "skills.load":
                return self._load_skill(arguments, limit, should_encode)
            if name == "skills.read_resource":
                return await self._read_resource(
                    arguments, limit, should_encode
                )
            return self._describe_tool(arguments, limit, should_encode)
        except ValueError as error:
            raise failure(
                "invalid_arguments",
                str(error)[:600],
                "按提示修正参数；需要完整输入说明时调用 tools.describe。",
            ) from error
        except OSError as error:
            raise failure(
                "skill_resource_unavailable",
                "技能资源暂时无法读取",
                "检查本地技能文件是否仍存在且可读，修复后再读取。",
            ) from error

    def _load_skill(
        self, arguments: dict[str, Any], limit: int, should_encode: bool
    ) -> tuple[object, str]:
        """加载技能正文并按预算执行单次序列化校验。

        Args: arguments, limit, should_encode。
        """
        result = load_skill(selected_skill(self.skills, arguments["name"]))
        if not limit and not should_encode:
            return result, ""
        encoded = json.dumps(result, ensure_ascii=False)
        if limit and len(encoded) > limit:
            raise failure(
                "context_budget_exceeded",
                "技能入口超过本轮上下文预算",
                "本轮未加载完整指令；把专项说明拆到 references，"
                "或增加上下文预算后重新加载。",
            )
        return result, encoded

    async def _read_resource(
        self, arguments: dict[str, Any], limit: int, should_encode: bool
    ) -> tuple[object, str]:
        """分页读取技能资源并在需要输出文本时校验预算上限。

        Args: arguments, limit, should_encode。
        """
        result, encoded = await read_skill_resource(
            self.skills,
            name=str(arguments["name"]),
            path=str(arguments["path"]),
            start_line=int(arguments.get("start_line", 1)),
            limit=int(arguments.get("limit", 80)),
            max_output_chars=limit or MAX_RESOURCE_CHARS,
        )
        if should_encode and len(encoded) > limit:
            raise failure(
                "context_budget_exceeded",
                "完整工具说明超过本次上下文预算",
                "本轮未加载完整指令；缩短技能入口或增加模型上下文预算后再读取。",
            )
        return result, encoded

    def _describe_tool(
        self, arguments: dict[str, Any], limit: int, should_encode: bool
    ) -> tuple[object, str]:
        """查询工具说明并在需要输出文本时校验预算上限。

        Args: arguments, limit, should_encode。
        """
        result = self.describe(self.specs, str(arguments["name"]))
        if not should_encode:
            return result, ""
        encoded = json.dumps(result, ensure_ascii=False)
        if len(encoded) > limit:
            raise failure(
                "context_budget_exceeded",
                "完整工具说明超过本次上下文预算",
                "本轮未加载完整指令；缩短技能入口或增加模型上下文预算后再读取。",
            )
        return result, encoded


def validate_arguments(spec: ToolSpec, arguments: dict[str, Any]) -> None:
    """按工具输入定义校验参数有效性。Args: spec, arguments。"""
    try:
        issues = _argument_issues(spec, arguments)
    except Exception as error:
        raise failure(
            "invalid_tool_schema",
            "工具输入定义无效或引用不可解析",
            "请维护者修复工具 Schema；不访问外部引用，不要反复更换业务参数。",
        ) from error
    if issues:
        raise failure(
            "invalid_arguments",
            "; ".join(issues),
            "工具尚未执行；修正字段后重新调用，"
            "或用 tools.describe 查询完整输入定义。",
        )


def _argument_issues(spec: ToolSpec, arguments: dict[str, Any]) -> list[str]:
    """收集参数违反输入定义的问题摘要。Args: spec, arguments。"""
    validator = cast(
        SchemaValidator,
        Draft202012Validator(spec.parameters, registry=Registry()),
    )
    issues: list[str] = []
    for error in validator.iter_errors(arguments):
        path = ".".join(str(part) for part in error.absolute_path) or "$"
        rule = str(error.validator)
        expected = json.dumps(error.validator_value, ensure_ascii=False)
        issues.append(f"{path}: {rule}={expected[:300]}")
        if len(issues) == MAX_ARGUMENT_ISSUES:
            break
    return issues
