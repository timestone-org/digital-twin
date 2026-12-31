"""从已提交 OpenAPI 生成报告 TypeScript 契约。"""

import json
import shutil
import subprocess
import sys
from pathlib import Path

from pydantic import BaseModel, ConfigDict, Field, JsonValue

ROOT = Path(__file__).resolve().parents[4]  # 仓库根目录
SPEC = ROOT / "server/services/platform-server/openapi.json"  # 源契约文件
OUTPUT = ROOT / "web/packages/contracts/src/report.ts"  # 输出契约文件
ROOTS = (  # 报告契约根 schema 名称
    "ReportTemplateCreateIn",
    "TemplateUpdateIn",
    "ReportTemplateOut",
    "ReportTemplateSummaryOut",
    "TemplateBody",
    "DocumentNode",
    "MetricDef",
    "PageSettings",
    "PreviewIn",
    "PreviewOut",
    "RenderCreateIn",
    "RenderOut",
    "RenderDetailOut",
    "ScheduleCreateIn",
    "ScheduleUpdateIn",
    "ScheduleOut",
    "ReportRuntimeOut",
    "ImportResultOut",
    "ValidationOut",
    "ImportTicketOut",
    "ImportTicketIn",
    "ImportStartIn",
    "ReportCollectSource",
    "ReportCollectPoint",
    "ReportApiConnectionCreateIn",
    "ReportApiConnectionUpdateIn",
    "ReportApiConnectionItemOut",
    "ReportApiProbeIn",
    "ReportApiProbeOut",
    "LatestRenderOut",
    "ReportAssetUploadOut",
)
ALIASES = (  # 导出的类型别名映射
    ("ReportTemplate", "ReportTemplateOut"),
    ("ReportTemplateSummary", "ReportTemplateSummaryOut"),
    ("ReportTemplateCreate", "ReportTemplateCreateIn"),
    ("ReportTemplateUpdate", "TemplateUpdateIn"),
    ("ReportBody", "TemplateBody"),
    ("ReportDocument", "DocumentNode"),
    ("ReportMetric", "MetricDef"),
    ("ReportPage", "PageSettings"),
    ("ReportPreview", "PreviewOut"),
    ("ReportRender", "RenderOut"),
    ("ReportRenderDetail", "RenderDetailOut"),
    ("ReportSchedule", "ScheduleOut"),
    ("ReportScheduleCreate", "ScheduleCreateIn"),
    ("ReportScheduleUpdate", "ScheduleUpdateIn"),
    ("ReportApiConnectionItem", "ReportApiConnectionItemOut"),
    ("ReportApiConnectionCreate", "ReportApiConnectionCreateIn"),
    ("ReportApiConnectionUpdate", "ReportApiConnectionUpdateIn"),
    ("ReportApiProbe", "ReportApiProbeOut"),
    ("ReportLatestRender", "LatestRenderOut"),
    ("ReportAssetUpload", "ReportAssetUploadOut"),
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
    """OpenAPI 文档中的组件定义集合。"""

    schemas: dict[str, Schema]


class OpenApi(BaseModel):
    """用于契约导出的 OpenAPI 文档模型。"""

    components: Components


def dependencies(schema: Schema) -> list[Schema]:
    """提取给定 schema 节点下的直接子 schema。

    Args: schema。
    """
    children = [*schema.properties.values(), *schema.any_of, *schema.all_of]
    if schema.items:
        children.append(schema.items)
    if isinstance(schema.additional, Schema):
        children.append(schema.additional)
    return children


def referenced(schemas: dict[str, Schema]) -> set[str]:
    """收集从根 schema 出发可达的全部 schema 名称。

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
    """将 JSON Schema 节点转换为 TypeScript 类型表达式。

    Args: schema。
    """
    if schema.ref:
        return f"ReportSchemas[{json.dumps(schema.ref.rsplit('/', 1)[-1])}]"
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
    """将基础或复合结构 schema 转换为 TypeScript 类型。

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
    """将对象 schema 转换为 TypeScript 对象或字典类型。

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
    """根据 schema 字典生成格式化后的报告契约文本。

    Args: schemas。
    """
    fields = [
        f"{json.dumps(name)}: {type_of(schemas[name])};"
        for name in sorted(referenced(schemas))
    ]
    aliases = [
        f"export type {name} = ReportSchemas[{json.dumps(target)}];"
        for name, target in ALIASES
    ]
    source = (
        "/** @fileoverview 从 platform OpenAPI 生成的报告契约。 */\n"
        "export interface ReportSchemas {\n"
        + "\n".join(fields)
        + "\n}\n"
        + "\n".join(aliases)
        + "\n"
    )
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise RuntimeError("请先将 pnpm 加入 PATH")
    result = subprocess.run(  # noqa: S603
        [pnpm, "--silent", "exec", "prettier", "--parser", "typescript"],
        input=source,
        text=True,
        capture_output=True,
        check=True,
        cwd=ROOT / "web",
        timeout=60,
    )
    return result.stdout


def main() -> None:
    """校验或写出报告 TypeScript 契约文件。"""
    content = render(
        OpenApi.model_validate_json(SPEC.read_text()).components.schemas
    )
    if "--check" in sys.argv:
        if OUTPUT.read_text() != content:
            raise SystemExit("报告前端类型与 OpenAPI 不一致")
        return
    OUTPUT.write_text(content)


if __name__ == "__main__":
    main()
