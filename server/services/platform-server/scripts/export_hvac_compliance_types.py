"""从 platform OpenAPI 生成空调达标与模型维护契约。"""

import shutil
import subprocess
import sys
from pathlib import Path

from scripts.export_report_types import OpenApi, type_of

ROOT = Path(__file__).resolve().parents[4]  # 仓库根目录
OUTPUT = ROOT / "web/packages/contracts/src/hvacCompliance.ts"  # 输出契约文件
NAMES = (  # 待导出的模型契约名称
    "SourceRangeOut",
    "StartupSourceCheckOut",
    "PredictionMode",
    "AcModelCreateIn",
    "MetricLimitIn",
    "MetricLimitOut",
    "WinterPeriodIn",
    "CompliancePolicyIn",
    "CompliancePolicyOut",
    "EffectiveComplianceOut",
    "AcTrainingScheduleIn",
    "AcTrainingScheduleOut",
    "PredictReadingsIn",
    "ShutdownLossPredictIn",
    "ShutdownLossPredictOut",
    "WorkflowKind",
    "WorkflowRunningSet",
    "AcWorkflowBindingIn",
    "AcWorkflowBindingAssessmentOut",
    "AcWorkflowBindingOut",
    "AcWorkflowBindingsIn",
    "AcWorkflowCandidateOut",
)
ALIASES = (  # 导出的类型别名映射
    ("StartupSourceCheck", "StartupSourceCheckOut"),
    ("AcModelPredictionMode", "PredictionMode"),
    ("AcModelCreateInput", "AcModelCreateIn"),
    ("AcCompliancePolicyInput", "CompliancePolicyIn"),
    ("AcCompliancePolicy", "CompliancePolicyOut"),
    ("AcEffectiveCompliance", "EffectiveComplianceOut"),
    ("AcWinterPeriod", "WinterPeriodIn"),
    ("AcTrainingScheduleInput", "AcTrainingScheduleIn"),
    ("AcTrainingSchedule", "AcTrainingScheduleOut"),
    ("AcShutdownLossInput", "ShutdownLossPredictIn"),
    ("AcShutdownLoss", "ShutdownLossPredictOut"),
    ("AcWorkflowBindingInput", "AcWorkflowBindingIn"),
    ("AcWorkflowBindingAssessment", "AcWorkflowBindingAssessmentOut"),
    ("AcWorkflowBinding", "AcWorkflowBindingOut"),
    ("AcWorkflowBindingsInput", "AcWorkflowBindingsIn"),
    ("AcWorkflowCandidate", "AcWorkflowCandidateOut"),
)


def render() -> str:
    """读取 OpenAPI 并生成空调达标 TypeScript 契约内容。"""
    schema = OpenApi.model_validate_json(
        (ROOT / "server/services/platform-server/openapi.json").read_text()
    )
    rows = [
        "/** @fileoverview 从 platform OpenAPI 生成的空调模型契约。 */",
        "export interface HvacComplianceSchemas {",
    ]
    for name in NAMES:
        shape = type_of(schema.components.schemas[name]).replace(
            "ReportSchemas", "HvacComplianceSchemas"
        )
        rows.append(f'  "{name}": {shape}')
    rows.append("}")
    rows.extend(
        f'export type {alias} = HvacComplianceSchemas["{name}"]'
        for alias, name in ALIASES
    )
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise RuntimeError("生成契约需要 pnpm")
    return subprocess.run(  # noqa: S603 - 固定本地格式化命令
        [pnpm, "--silent", "exec", "prettier", "--stdin-filepath", str(OUTPUT)],
        input="\n".join(rows),
        text=True,
        capture_output=True,
        check=True,
        timeout=60,
        cwd=ROOT / "web",
    ).stdout


def main() -> None:
    """校验或写出空调达标 TypeScript 契约文件。"""
    made = render()
    if "--check" in sys.argv:
        if OUTPUT.read_text() != made:
            raise SystemExit("季节达标契约与 OpenAPI 不一致")
    else:
        OUTPUT.write_text(made)


if __name__ == "__main__":
    main()
