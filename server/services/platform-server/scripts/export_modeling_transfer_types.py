"""从 platform OpenAPI 生成流水线迁移契约。"""

import shutil
import subprocess
import sys
from pathlib import Path

from scripts.export_report_types import OpenApi, type_of

ROOT = Path(__file__).resolve().parents[4]  # 仓库根目录
# 输出契约文件路径
OUTPUT = ROOT / "web/packages/contracts/src/modelingTransfer.ts"
ALIASES = (  # 导出的契约类型别名映射
    ("PipelineTransferDocument", "ModelingTransferDocument"),
    ("PipelineImportIn", "ModelingPipelineImportInput"),
    ("PipelineImportInspection", "ModelingImportInspection"),
    ("TransferPipeline", "ModelingTransferPipeline"),
    ("TransferOperator", "ModelingTransferOperator"),
    ("TransferIssue", "ModelingTransferIssue"),
)
REFERENCES = (*ALIASES, ("PipelineGraph", "ModelingGraph"))  # 引用替换映射


def render() -> str:
    """读取 OpenAPI 并生成流水线迁移 TypeScript 契约内容。"""
    schema = OpenApi.model_validate_json(
        (ROOT / "server/services/platform-server/openapi.json").read_text()
    )
    rows = [
        "/** @fileoverview 从 platform OpenAPI 生成的流水线迁移契约。 */",
        "import type { ModelingGraph } from './modeling'",
    ]
    for name, alias in ALIASES:
        shape = type_of(schema.components.schemas[name])
        for original, target in REFERENCES:
            shape = shape.replace(f'ReportSchemas["{original}"]', target)
        rows.append(f"export type {alias} = {shape}\n")
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise RuntimeError("生成契约需要 pnpm")
    return subprocess.run(  # noqa: S603
        [
            pnpm,
            "--silent",
            "--pm-on-fail=ignore",
            "exec",
            "prettier",
            "--stdin-filepath",
            str(OUTPUT),
        ],
        input="\n".join(rows),
        text=True,
        capture_output=True,
        check=True,
        timeout=60,
        cwd=ROOT / "web",
    ).stdout


def main() -> None:
    """校验或写出流水线迁移 TypeScript 契约文件。"""
    made = render()
    if "--check" in sys.argv:
        if OUTPUT.read_text() != made:
            raise SystemExit("流水线迁移契约与 OpenAPI 不一致")
    else:
        OUTPUT.write_text(made)


if __name__ == "__main__":
    main()
