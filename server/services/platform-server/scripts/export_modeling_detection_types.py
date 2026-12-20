"""从 platform OpenAPI 生成分析建模扩展契约。"""

import shutil
import subprocess
import sys
from pathlib import Path

from scripts.export_report_types import OpenApi, type_of

ROOT = Path(__file__).resolve().parents[4]  # 仓库根目录
# 输出契约文件路径
OUTPUT = ROOT / "web/packages/contracts/src/modelingDetection.ts"
ALIASES = (  # 导出的契约类型别名映射
    ("BuiltinTemplateCategory", "ModelingBuiltinTemplateCategory"),
    ("BuiltinModelingTemplateOut", "ModelingBuiltinTemplate"),
    ("DetectionRow", "DetectionRow"),
    ("AnomalyDecisionOut", "AnomalyDecision"),
    ("OpenModelDetectOut", "OpenModelDetect"),
    ("OpenModelDetectIn", "OpenModelDetectRequest"),
    ("OpenModelMissingPolicyOut", "OpenModelMissingPolicy"),
    ("OpenModelInputOut", "OpenModelInput"),
    ("OpenModelDerivedOut", "OpenModelDerived"),
    ("OpenModelOutputOut", "OpenModelOutput"),
    ("OpenModelFixedDataPeriodOut", "OpenModelFixedDataPeriod"),
    ("OpenModelCalendarDataPeriodOut", "OpenModelCalendarDataPeriod"),
    ("OpenModelSignatureOut", "OpenModelSignature"),
    ("JsonValue", "ModelingJsonValue"),
    ("OpenModelCalculateIn", "OpenModelCalculateRequest"),
    ("OpenModelCalculateOut", "OpenModelCalculate"),
    ("ModelVersionUpdateIn", "ModelingVersionUpdateInput"),
    ("ModelVersionFolderOut", "ModelingVersionFolder"),
    ("BdmCatalogItemOut", "ModelingBdmCatalogItem"),
    ("BdmKind", "ModelingBdmKind"),
    ("BdmCatalogOut", "ModelingBdmCatalog"),
    ("BdmSystemsOut", "ModelingBdmSystems"),
    ("BdmCapabilitiesOut", "ModelingBdmCapabilities"),
    ("BdmIndicatorSourceOut", "ModelingBdmIndicatorSource"),
    ("BdmIndicatorOut", "ModelingBdmIndicator"),
    ("BdmIndicatorsOut", "ModelingBdmIndicators"),
    ("ModelingConfiguration", "ModelingConfiguration"),
    ("ModelingParameterNodeOut", "ModelingParameterNode"),
    ("ModelingConfigurationOut", "ModelingConfigurationDetail"),
    ("ModelingTemplateCreateIn", "ModelingTemplateCreateInput"),
    ("ModelingTemplateUpdateIn", "ModelingTemplateUpdateInput"),
    ("ModelingTemplateOut", "ModelingTemplate"),
    ("ModelingInstanceCreateIn", "ModelingInstanceCreateInput"),
    ("ModelingInstanceConfigureIn", "ModelingInstanceConfigureInput"),
    ("ModelingInstanceDeployIn", "ModelingInstanceDeployInput"),
    ("ModelingInstanceOut", "ModelingInstance"),
)
REFERENCES = (  # 需替换为本地别名的引用映射
    *ALIASES,
    ("FiniteSensor", "number"),
    ("OpenModelInfoOut", "OpenModelInfo"),
    ("OpenModelWarningOut", "OpenModelWarning"),
    ("OperatorOut", "ModelingOperator"),
    ("RunSummaryOut", "ModelingRunSummary"),
)


def render() -> str:
    """读取 OpenAPI 并生成分析建模扩展 TypeScript 契约内容。"""
    schema = OpenApi.model_validate_json(
        (ROOT / "server/services/platform-server/openapi.json").read_text()
    )
    rows = [
        "/** @fileoverview 从 platform OpenAPI 生成的分析建模扩展契约。 */",
        "import type { OpenModelInfo, OpenModelWarning, "
        "ModelingOperator, ModelingRunSummary } from './modeling'",
    ]
    for name, alias in ALIASES:
        shape = type_of(schema.components.schemas[name])
        for original, target in REFERENCES:
            shape = shape.replace(f'ReportSchemas["{original}"]', target)
        shape = shape.replace("number | number", "number")
        rows.append(f"export type {alias} = {shape}\n")
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise RuntimeError("生成契约需要 pnpm")
    return subprocess.run(  # noqa: S603
        [pnpm, "--silent", "exec", "prettier", "--stdin-filepath", str(OUTPUT)],
        input="\n".join(rows),
        text=True,
        capture_output=True,
        check=True,
        timeout=60,
        cwd=ROOT / "web",
    ).stdout


def main() -> None:
    """校验或写出分析建模扩展 TypeScript 契约文件。"""
    made = render()
    if "--check" in sys.argv:
        if OUTPUT.read_text() != made:
            raise SystemExit("建模生成契约与 OpenAPI 不一致")
    else:
        OUTPUT.write_text(made)


if __name__ == "__main__":
    main()
