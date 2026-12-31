"""按 Git 差异规划本地检查、持续集成作业与测试范围。"""

from __future__ import annotations

import json
import os
import re
import subprocess
import sys
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # 仓库根目录。
SERVICES = {  # 服务目录名到测试套件标识的映射。
    "auth-server": "auth",
    "platform-server": "platform",
    "opcua-server": "opcua",
    "collector-server": "collector",
    "ai-server": "assistant",
    "hierarchy-server": "hierarchy",
    "realtime-hub": "realtime",
}
DOMAINS = {  # 领域共享包到消费服务套件集合的映射。
    "timeseries": {"platform", "collector"},
    "collectwire": {"platform", "collector"},
    "llmcore": {"platform", "assistant", "knowledge"},
}
ALL = frozenset(  # 全量检查涉及的全部后端套件标识。
    {*SERVICES.values(), "knowledge", *DOMAINS, "lib", "deployment"}
)
# 每次运行必选的基础作业集合。
REQUIRED = frozenset({"secrets", "structure", "hygiene"})
UNIT_DEPTH = 4  # 识别服务或领域子目录所需的最小路径分段数。
# 前端页面目录路径匹配模式。
PAGE = re.compile(r"web/app/(src|tests)/pages/([A-Za-z][A-Za-z0-9]*)/")
# 纯文档变更路径匹配模式。
DOCS = re.compile(r"(?:docs/.*|[^/]+|\.github/.*)\.md$")
PLATFORM_INPUTS = (  # 会被后端平台测试直接读取的前端文件前缀。
    "web/packages/contracts/",
    "web/packages/tokens/",
    "web/app/tests/pages/Modeling/fixtures/",
    "web/app/tests/pages/Modeling/scripts/templates.test.ts",
    "web/app/src/features/reports/",
    "web/app/src/pages/Reports/Editor/scripts/apiSourceForm.ts",
)


@dataclass
class Scope:
    """一轮验证的模块并集。"""

    suites: set[str] = field(default_factory=set[str])
    pages: set[str] = field(default_factory=set[str])
    should_test_web: bool = False
    should_test_wire: bool = False
    should_check_contracts: bool = False
    should_audit: bool = False
    should_check_generated: bool = False
    should_check_e2e: bool = False

    def jobs(self) -> set[str]:
        """按是否需要运行对应的测试、构建和报告确定作业。"""
        jobs: set[str] = set()
        if self.suites:
            jobs.update(("server-static", "server-test", "server-coverage"))
        if self.should_check_generated:
            jobs.add("web-static")
        if self.should_test_web or self.pages or self.should_check_e2e:
            jobs.update(("web-static", "web-lint"))
        if self.should_test_web:
            jobs.update(("web-test", "web-coverage"))
        elif self.pages or self.should_test_wire:
            jobs.add("web-focused")
        if self.should_check_contracts:
            jobs.add("contracts")
        if self.should_audit:
            jobs.add("supply-chain")
        return jobs

    def outputs(self) -> dict[str, str]:
        """仅输出已知模块标识，文件名不传给 shell。"""
        return {
            "jobs": json.dumps(sorted(self.jobs()), separators=(",", ":")),
            "suites": " ".join(sorted(self.suites)),
            "pages": (
                "" if self.should_test_web else " ".join(sorted(self.pages))
            ),
            "wire": str(self.should_test_wire).lower(),
        }


def selected_service(directory: str) -> bool:
    """判断指定服务目录是否在当前选中的验证范围内。

    Args: directory。
    """
    suites = os.environ.get("CI_SUITES")
    if suites is None:
        return True
    if directory == "ai-server":
        return bool({"assistant", "knowledge"}.intersection(suites.split()))
    if directory in {"assistant", "knowledge"}:
        return directory in suites.split()
    return SERVICES[directory] in suites.split()


def full() -> Scope:
    """构建覆盖全部后端套件、前端测试、契约检查与审计的全量计划。"""
    return Scope(
        set(ALL),
        should_test_web=True,
        should_check_contracts=True,
        should_audit=True,
    )


def git(*args: str) -> str:
    """执行仓库命令并返回解码后的原始输出。

    Args: args。
    """
    raw = subprocess.check_output(["git", *args], cwd=ROOT, timeout=30)
    return os.fsdecode(raw)


def baseline() -> str:
    """获取当前分支相对于主干分支的合并基点提交号。"""
    try:
        return git("merge-base", "origin/main", "HEAD").strip()
    except subprocess.SubprocessError:
        return ""


def changes(base: str, *, is_local: bool) -> set[str] | None:
    """计算相对指定基准提交的变更文件路径集合。

    Args: base, is_local。
    """
    if not re.fullmatch("[a-f0-9]{40}", base) or base == "0" * 40:
        return None
    try:
        end = [] if is_local else ["HEAD"]
        raw = git("diff", "--name-only", "-z", "--no-renames", base, *end, "--")
        if is_local:
            raw += git(
                "diff",
                "--cached",
                "--name-only",
                "-z",
                "--no-renames",
                "HEAD",
                "--",
            )
            raw += git("ls-files", "--others", "--exclude-standard", "-z")
        return set(raw.split("\0")) - {""}
    except subprocess.SubprocessError:
        return None


def web_path(scope: Scope, path: str) -> None:
    """将前端变更路径映射为受影响的页面与套件范围。

    Args: scope, path。
    """
    if path.startswith(PLATFORM_INPUTS):
        scope.suites.add("platform")
    if path.startswith(("web/app/src/features/ai/", "web/packages/contracts/")):
        scope.suites.add("assistant")
    if path == "web/packages/contracts/src/knowledgeSourcePreview.ts":
        scope.suites.add("knowledge")
        scope.should_check_contracts = True
    match = PAGE.match(path)
    if match and (ROOT / "web/app/src/pages" / match[2]).is_dir():
        scope.pages.add(match[2])
        if match[2] == "Modeling":
            scope.pages.add("Hvac")
    else:
        scope.should_test_web = True


def server_path(scope: Scope, path: str) -> bool:
    """将后端变更路径映射为受影响的套件与契约检查范围。

    Args: scope, path。
    """
    parts = path.split("/")
    if path.startswith("server/lib/"):
        scope.suites.update(ALL)
        scope.should_check_contracts = scope.should_test_wire = True
        return True
    if len(parts) < UNIT_DEPTH:
        return False
    kind, unit, area = parts[1:4]
    if kind == "domain" and unit in DOMAINS:
        scope.suites.add(unit)
        if area != "tests":
            scope.suites.update(DOMAINS[unit])
            scope.should_check_contracts = True
        scope.should_test_wire |= (
            unit in {"llmcore", "collectwire"} and area != "tests"
        ) or "fixtures" in parts
        return True
    if kind != "services" or unit not in SERVICES:
        return False
    if unit == "ai-server":
        ai_server_path(scope, parts)
        return True
    service_path(scope, SERVICES[unit], area, path)
    return True


def ai_server_path(scope: Scope, parts: list[str]) -> None:
    """根据子模块路径更新人工智能服务的验证范围。

    Args: scope, parts。
    """
    area = parts[3]
    sub = parts[4] if len(parts) > UNIT_DEPTH else ""
    if area in {"assistant", "knowledge"} and sub == "tests":
        scope.suites.add(area)
        scope.should_test_wire |= "fixtures" in parts
        return
    if (
        (area == "src" and sub in {"ai_assistant", "knowledge_server"})
        or (
            area == "knowledge"
            and sub in {"migrations", "scripts", "openapi.json"}
        )
        or (area == "assistant" and sub in {"migrations", "openapi.json"})
    ):
        scope.suites.update(("assistant", "knowledge"))
        scope.should_check_contracts = scope.should_test_wire = True
        return
    scope.suites.update(("assistant", "knowledge", "platform", "auth"))
    scope.should_check_contracts = scope.should_test_wire = True


def service_path(scope: Scope, name: str, area: str, path: str) -> None:
    """根据服务内子路径更新受影响的验证套件与跨服务检查项。

    Args: scope, name, area, path。
    """
    scope.suites.add(name)
    if area == "tests":
        scope.should_test_wire |= "fixtures" in path.split(
            "/"
        ) or path.endswith("/test_modeling_report_coverage.py")
        return
    scope.should_check_contracts = True
    if area == "openapi.json":
        scope.should_check_generated = scope.should_test_wire = True
        if name == "platform":
            scope.suites.update(("auth", "assistant"))
    if name == "hierarchy" and area == "scripts":
        scope.should_check_generated = True
    if name == "realtime":
        scope.suites.update(("platform", "knowledge"))
    if name == "assistant":
        scope.suites.add("knowledge")
    if name == "collector" and area == "migrations":
        scope.suites.add("platform")
    if name == "platform":
        platform_path(scope, area, path)
    else:
        scope.should_test_wire |= name in {"assistant", "knowledge", "realtime"}


def platform_path(scope: Scope, area: str, path: str) -> None:
    """根据平台服务变更路径补充关联检查与联测标志。

    Args: scope, area, path。
    """
    if area == "nodetools":
        scope.should_audit = True
    if area == "scripts":
        scope.suites.add("deployment")
        scope.should_check_generated |= "/export_" in path
    if "/apps/ai_gateway/management.json" in path:
        scope.suites.add("assistant")
    scope.should_test_wire |= area in {"migrations", "scripts"} or any(
        item in path
        for item in (
            "/apps/modeling/",
            "/apps/llm_providers/",
            "/apps/hvac/datasets.py",
            "/apps/hvac/startups.py",
            "/apps/mcp/",
            "/apps/dashboard/module_types.json",
        )
    )


def plan(paths: list[str] | set[str] | None) -> Scope:
    """汇总一批变更路径对应的最小充分验证范围。

    Args: paths。
    """
    if paths is None:
        return full()
    scope = Scope()
    for path in paths:
        if DOCS.fullmatch(path):
            continue
        if path.endswith(("/pyproject.toml", "/package.json")):
            return full()
        if path.startswith(("web/app/", "web/packages/")):
            web_path(scope, path)
            continue
        if path.startswith("web/e2e/"):
            scope.should_check_e2e = True
            continue
        if path.startswith("web/"):
            scope.should_test_web = scope.should_audit = True
            continue
        if path.startswith("server/deploy/"):
            scope.suites.add("deployment")
            continue
        if not path.startswith("server/") or not server_path(scope, path):
            return full()
    return scope


def verify_jobs(expected: set[str], results: dict[str, str]) -> None:
    """校验各作业执行结果与预期验证计划是否完全一致。

    Args: expected, results。
    """
    required = expected | REQUIRED
    if (
        results.keys() != full().jobs() | REQUIRED | {"web-focused"}
        or not required <= results.keys()
    ):
        raise ValueError("汇总作业依赖与计划不一致")
    for job, result in results.items():
        if result != ("success" if job in required else "skipped"):
            raise ValueError(f"作业结果与计划不符：{job}={result}")


def workflow() -> None:
    """生成并输出工作流运行时所需的验证范围参数。"""
    if os.environ.get("ACT"):
        outputs: dict[str, str] = json.loads(os.environ["LOCAL_SCOPE"])
    elif os.environ["GITHUB_EVENT_NAME"] == "push":
        outputs = plan(
            changes(os.environ["BASELINE"], is_local=False)
        ).outputs()
    else:
        outputs = full().outputs()
    with Path(os.environ["GITHUB_OUTPUT"]).open("a") as target:
        for key, value in outputs.items():
            target.write(f"{key}={value}\n")
            sys.stdout.write(f"{key}={value}\n")


def main() -> None:
    """按命令行模式输出验证计划、校验作业结果或生成事件参数。"""
    mode = sys.argv[1]
    if mode == "workflow":
        workflow()
        return
    if mode == "gate":
        needs: dict[str, dict[str, str]] = json.loads(os.environ["RESULTS"])
        selected: list[str] = json.loads(os.environ["EXPECTED"])
        verify_jobs(set(selected), {k: v["result"] for k, v in needs.items()})
        return
    if mode == "baseline":
        sys.stdout.write(f"{baseline()}\n")
        return
    base = baseline()
    paths = None if "--full" in sys.argv else changes(base, is_local=True)
    scope = plan(paths)
    outputs = scope.outputs()
    if mode == "event":
        event = {
            "ref": "refs/heads/main",
            "before": base,
            "ci_scope": json.dumps(outputs),
        }
        sys.stdout.write(json.dumps(event))
    elif mode == "local":
        for key, value in outputs.items():
            sys.stdout.write(f"{key}={value}\n")
        if paths is None and "--full" not in sys.argv:
            sys.stderr.write("无法获取差异，执行全量检查\n")
    else:
        raise ValueError(mode)


if __name__ == "__main__":
    main()
