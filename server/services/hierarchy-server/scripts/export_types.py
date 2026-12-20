"""从已提交 OpenAPI 生成层级图 TypeScript 契约。"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, JsonValue

ROOT = Path(__file__).resolve().parents[4]  # 仓库根目录
SPEC = ROOT / "server/services/hierarchy-server/openapi.json"  # 输入契约路径
OUTPUT = ROOT / "web/packages/contracts/src/hierarchy.ts"  # 输出类型路径
ROOTS = (  # 需要导出的根模型名称
    "HierarchyDocument",
    "HierarchyNode",
    "HierarchyEdge",
    "HierarchyPosition",
    "HierarchyViewport",
    "HierarchyPaper",
    "HierarchyCreate",
    "HierarchySave",
    "HierarchyRestore",
    "HierarchySummary",
    "HierarchyProject",
    "HierarchyPage",
    "HierarchyVersion",
    "HierarchyHistory",
    "HierarchyCapabilities",
)
ALIASES = (  # 对外导出的类型别名映射
    ("HierarchyDocument", "HierarchyDocument"),
    ("HierarchyNode", "HierarchyNode"),
    ("HierarchyEdge", "HierarchyEdge"),
    ("HierarchyPosition", "HierarchyPosition"),
    ("HierarchyViewport", "HierarchyViewport"),
    ("HierarchyPaper", "HierarchyPaper"),
    ("HierarchyCreate", "HierarchyCreate"),
    ("HierarchySave", "HierarchySave"),
    ("HierarchyRestore", "HierarchyRestore"),
    ("HierarchySummary", "HierarchySummary"),
    ("HierarchyProject", "HierarchyProject"),
    ("HierarchyPage", "HierarchyPage"),
    ("HierarchyVersion", "HierarchyVersion"),
    ("HierarchyHistory", "HierarchyHistory"),
    ("HierarchyCapabilities", "HierarchyCapabilities"),
)


class Schema(BaseModel):
    """生成器消费的 JSON Schema 子集。"""

    model_config = ConfigDict(extra="ignore", populate_by_name=True)
    ref: str | None = Field(default=None, alias="$ref")
    type: str | None = None
    const: JsonValue = None
    enum: list[JsonValue] = Field(default_factory=list[JsonValue])
    any_of: list["Schema"] = Field(
        default_factory=list["Schema"], alias="anyOf"
    )
    all_of: list["Schema"] = Field(
        default_factory=list["Schema"], alias="allOf"
    )
    items: "Schema | None" = None
    properties: dict[str, "Schema"] = Field(default_factory=dict[str, "Schema"])
    required: list[str] = Field(default_factory=list[str])
    additional: "Schema | bool | None" = Field(
        default=None, alias="additionalProperties"
    )


class Components(BaseModel):
    """表示 OpenAPI 文档中的组件定义集合。"""

    schemas: dict[str, Schema]


class OpenApi(BaseModel):
    """表示生成器所需的 OpenAPI 文档顶层结构。"""

    components: Components


def dependencies(schema: Schema) -> list[Schema]:
    """收集当前模式节点直接包含的子模式列表。

    Args: schema。
    """
    children = [*schema.properties.values(), *schema.any_of, *schema.all_of]
    if schema.items:
        children.append(schema.items)
    if isinstance(schema.additional, Schema):
        children.append(schema.additional)
    return children


def referenced(schemas: dict[str, Schema]) -> set[str]:
    """从根模型出发收集全部可达的引用模型名称。

    Args: schemas。
    """
    found: set[str] = set(ROOTS)
    pending = [schemas[name] for name in ROOTS]
    while pending:
        schema = pending.pop()
        if schema.ref:
            name = schema.ref.rsplit("/", 1)[-1]
            if name not in found:
                found.add(name)
                pending.append(schemas[name])
        pending.extend(dependencies(schema))
    return found


def type_of(schema: Schema) -> str:
    """将单个模式节点转换为对应的 TypeScript 类型表达式。

    Args: schema。
    """
    if schema.ref:
        return f"HierarchySchemas[{json.dumps(schema.ref.rsplit('/', 1)[-1])}]"
    if "const" in schema.model_fields_set:
        return json.dumps(schema.const)
    if schema.enum:
        return " | ".join(json.dumps(value) for value in schema.enum)
    if schema.any_of:
        return " | ".join(type_of(value) for value in schema.any_of)
    if schema.all_of:
        return " & ".join(type_of(value) for value in schema.all_of)
    return structural_type(schema)


def structural_type(schema: Schema) -> str:
    """转换数组、对象及基础标量模式为 TypeScript 类型。

    Args: schema。
    """
    if schema.type == "array":
        return f"({type_of(schema.items or Schema())})[]"
    if schema.type == "object":
        return object_type(schema)
    kinds = {
        "string": "string",
        "number": "number",
        "integer": "number",
        "boolean": "boolean",
        "null": "null",
    }
    return kinds.get(schema.type or "", "unknown")


def object_type(schema: Schema) -> str:
    """将对象模式转换为字面量结构或键值映射类型。

    Args: schema。
    """
    if schema.properties:
        fields = [
            f"{json.dumps(name)}{'' if name in schema.required else '?'}: "
            f"{type_of(value)}"
            for name, value in schema.properties.items()
        ]
        return "{ " + "; ".join(fields) + " }"
    value = (
        type_of(schema.additional)
        if isinstance(schema.additional, Schema)
        else "unknown"
    )
    return f"Record<string, {value}>"


def render(schemas: dict[str, Schema]) -> str:
    """生成并格式化层级图前端 TypeScript 契约源码。

    Args: schemas。
    """
    fields = [
        f"{json.dumps(name)}: {type_of(schemas[name])};"
        for name in sorted(referenced(schemas))
    ]
    aliases = [
        f"export type {name} = HierarchySchemas[{json.dumps(target)}];"
        for name, target in ALIASES
    ]
    source = (
        "/** @fileoverview 从 hierarchy OpenAPI 生成的层级图契约。 */\n"
        "export interface HierarchySchemas {\n"
        + "\n".join(fields)
        + "\n}\n"
        + "\n".join(aliases)
        + "\n"
    )
    pnpm = shutil.which("corepack")
    if pnpm is None:
        raise RuntimeError("请先将 pnpm 加入 PATH")
    result = subprocess.run(  # noqa: S603  # 固定本地工具与格式化参数
        [
            pnpm,
            "pnpm@11.21.0",
            "--silent",
            "exec",
            "prettier",
            "--parser",
            "typescript",
        ],
        input=source,
        text=True,
        capture_output=True,
        check=True,
        cwd=ROOT / "web",
        timeout=60,
    )
    return result.stdout


def main() -> None:
    """写出层级图 TypeScript 契约文件，或在校验模式下比对一致性。"""
    content = render(
        OpenApi.model_validate_json(SPEC.read_text()).components.schemas
    )
    if "--check" in sys.argv:
        if OUTPUT.read_text() != content:
            raise SystemExit("层级图前端类型与 OpenAPI 不一致")
        return
    OUTPUT.write_text(content)


if __name__ == "__main__":
    main()
