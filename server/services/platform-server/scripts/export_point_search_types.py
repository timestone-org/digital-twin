"""从 platform OpenAPI 生成点位语义检索契约。"""

import shutil
import subprocess
import sys
from pathlib import Path

from scripts.export_report_types import OpenApi, type_of

ROOT = Path(__file__).resolve().parents[4]  # 仓库根目录
OUTPUT = ROOT / "web/packages/contracts/src/collectSearch.ts"  # 输出契约文件


def render() -> str:
    """读取 OpenAPI 并生成点位语义检索 TypeScript 契约内容。"""
    schema = OpenApi.model_validate_json(
        (ROOT / "server/services/platform-server/openapi.json").read_text()
    )
    rows = ["/** @fileoverview 从 platform OpenAPI 生成的点位语义检索契约。 */"]
    for name in ("PointMatchOut", "PointMatchesOut"):
        shape = type_of(schema.components.schemas[name])
        shape = shape.replace('ReportSchemas["PointMatchOut"]', "PointMatchOut")
        rows.append(f"export type {name} = {shape}\n")
    raw = "\n".join(rows)
    pnpm = shutil.which("pnpm")
    if pnpm is None:
        raise RuntimeError("生成契约需要 pnpm")
    return subprocess.run(  # noqa: S603
        [pnpm, "--silent", "exec", "prettier", "--stdin-filepath", str(OUTPUT)],
        input=raw,
        text=True,
        capture_output=True,
        check=True,
        timeout=60,
        cwd=ROOT / "web",
    ).stdout


def main() -> None:
    """校验或写出点位语义检索 TypeScript 契约文件。"""
    made = render()
    if "--check" in sys.argv:
        if OUTPUT.read_text() != made:
            raise SystemExit("点位检索契约与 OpenAPI 不一致")
    else:
        OUTPUT.write_text(made)


if __name__ == "__main__":
    main()
