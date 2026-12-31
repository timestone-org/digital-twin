"""机密扫描默认规则保持启用，窄例外按路径与整行联合排除。"""

import re
import tomllib
import unittest
from pathlib import Path
from typing import NotRequired, TypedDict, cast

ROOT = Path(__file__).resolve().parents[3]  # 仓库根目录
DOCUMENT = "docs/MODELING_MANAGEMENT_API.md"  # 允许幂等键例外的文档路径
NONCE = "9eb70de7-f8f7-4335-ab2b-b4aee4a5fed8"  # 文档中的示例幂等键
HEADER = f"Idempotency-Key: {NONCE}"  # 完整示例幂等请求头
CI_WORKFLOW = ".github/workflows/ci.yml"  # 主流水线工作流路径
# 耗时缓存恢复前缀示例行
CACHE_RESTORE_LINE = "          restore-keys: ci-test-timings-opcua-v2-"


class Allowlist(TypedDict, total=False):
    """扫描规则的允许列表配置项。"""

    condition: str
    regexTarget: str
    paths: list[str]
    regexes: list[str]


class Rule(TypedDict):
    """单条扫描规则及其允许列表配置。"""

    id: str
    allowlists: list[Allowlist]


class GitleaksConfig(TypedDict):
    """仓库机密扫描配置文件的结构定义。"""

    extend: dict[str, object]
    rules: list[Rule]
    allowlist: NotRequired[Allowlist]
    allowlists: NotRequired[list[Allowlist]]


def load_config() -> GitleaksConfig:
    """加载仓库的机密扫描配置。"""
    return cast(
        GitleaksConfig, tomllib.loads((ROOT / ".gitleaks.toml").read_text())
    )


def generic_rule() -> Rule:
    """获取通用密钥检测规则定义。"""
    rules = [
        rule
        for rule in load_config()["rules"]
        if rule["id"] == "generic-api-key"
    ]
    assert len(rules) == 1
    return rules[0]


def matches(pattern: str, value: str) -> bool:
    """按行尾精确锚定语义判断模式是否匹配文本。

    Args: pattern, value。
    """
    expression = pattern[:-1] + r"\Z" if pattern.endswith("$") else pattern
    return re.search(expression, value) is not None


def allows(allowlist: Allowlist, path: str, line: str) -> bool:
    """判断允许列表项是否放行指定路径与文本行。

    Args: allowlist, path, line。
    """
    predicates: list[bool] = []
    if paths := allowlist.get("paths"):
        predicates.append(any(matches(pattern, path) for pattern in paths))
    if patterns := allowlist.get("regexes"):
        predicates.append(
            allowlist.get("regexTarget") == "line"
            and any(matches(pattern, line) for pattern in patterns)
        )
    if allowlist.get("condition", "OR").upper() == "AND":
        return bool(predicates) and all(predicates)
    return any(predicates)


def is_generic_excluded(path: str, line: str) -> bool:
    """判断指定路径与文本行是否被通用规则排除。

    Args: path, line。
    """
    return any(
        allows(allowlist, path, line)
        for allowlist in generic_rule()["allowlists"]
    )


class GitleaksConfigTests(unittest.TestCase):
    """只有指定文档的完整 UUIDv4 幂等头可通过新增例外。"""

    def test_documented_idempotency_nonce_is_not_a_credential(self) -> None:
        """验证目标文档中的完整 UUIDv4 幂等头被例外放行。"""
        nonces = [NONCE, NONCE.upper()]
        nonces.extend(NONCE[:19] + variant + NONCE[20:] for variant in "89ab")
        lines = [
            f"{leading}Idempotency-Key: {nonce}{trailing}"
            for nonce in nonces
            for leading, trailing in (
                ("", ""),
                ("\n", ""),
                ("", "\r"),
                ("\n", "\r"),
            )
        ]
        for line in lines:
            with self.subTest(line=line):
                assert is_generic_excluded(DOCUMENT, line)

    def test_document_exception_requires_path_and_whole_line(self) -> None:
        """验证文档例外同时要求路径与整行联合匹配。"""
        selected = [
            item
            for item in generic_rule()["allowlists"]
            if allows(item, DOCUMENT, HEADER)
        ]
        assert len(selected) == 1
        assert selected[0].get("condition") == "AND"
        assert selected[0].get("regexTarget") == "line"
        assert selected[0].get("paths")
        assert selected[0].get("regexes")

    def test_same_nonce_under_authentication_headers_is_not_excluded(
        self,
    ) -> None:
        """验证相同示例值出现在鉴权类请求头下不会被排除。"""
        headers = (
            "Authorization: Bearer",
            "Authorization:",
            "API-Key:",
            "X-API-Key:",
            "X-Idempotency-Key:",
            "Idempotency-Keys:",
            "Idempotency-Key-Backup:",
        )
        for header in headers:
            with self.subTest(header=header):
                assert not is_generic_excluded(DOCUMENT, f"{header} {NONCE}")

    def test_same_nonce_outside_exact_document_is_not_excluded(self) -> None:
        """验证相同示例值出现在目标文档之外不会被排除。"""
        paths = (
            "docs/OTHER.md",
            "docs/MODELING_MANAGEMENT_API.md.backup",
            "archive/docs/MODELING_MANAGEMENT_API.md",
            ".env.example",
            "server/services/platform-server/src/platform_server/app.py",
            "web/app/src/main.ts",
        )
        for path in paths:
            with self.subTest(path=path):
                assert not is_generic_excluded(path, HEADER)

    def test_non_uuid_values_quotes_and_trailing_text_are_not_excluded(
        self,
    ) -> None:
        """验证非 UUID、带引号或含尾随文本的值不会被排除。"""
        values = (
            f'"{NONCE}"',
            f"'{NONCE}'",
            f"{NONCE} trailing",
            f"{NONCE} # comment",
            NONCE.replace("-", ""),
            NONCE[:-1],
            NONCE + "0",
            "opaque-token-without-a-uuid-shape",
        )
        for value in values:
            with self.subTest(value=value):
                assert not is_generic_excluded(
                    DOCUMENT, f"Idempotency-Key: {value}"
                )
        assert not is_generic_excluded(DOCUMENT, "example " + HEADER)

    def test_other_uuid_versions_and_variants_are_not_excluded(self) -> None:
        """验证其他版本或变体的 UUID 不会被文档例外排除。"""
        nonces = [NONCE[:14] + version + NONCE[15:] for version in "0157"]
        nonces.extend(NONCE[:19] + variant + NONCE[20:] for variant in "07cf")
        for nonce in nonces:
            with self.subTest(nonce=nonce):
                assert not is_generic_excluded(
                    DOCUMENT, f"Idempotency-Key: {nonce}"
                )

    def test_additional_lines_and_header_value_breaks_are_not_excluded(
        self,
    ) -> None:
        """验证附加换行或拆行的幂等头不会被文档例外排除。"""
        lines = (
            "text\n" + HEADER,
            HEADER + "\ntext",
            "\n\n" + HEADER,
            "Idempotency-Key:\n" + NONCE,
            "Idempotency-Key:\r\n" + NONCE,
            HEADER + "\r\ntext",
            HEADER + "\n",
        )
        for line in lines:
            with self.subTest(line=line):
                assert not is_generic_excluded(DOCUMENT, line)

    def test_default_generic_and_provider_rules_remain_enabled(self) -> None:
        """验证默认通用规则与供应商规则保持全部启用。"""
        config = load_config()
        assert config["extend"]["useDefault"] is True
        assert not config["extend"].get("disabledRules")
        assert not config.get("allowlist")
        assert not config.get("allowlists")
        assert {rule["id"] for rule in config["rules"]} == {"generic-api-key"}
        assert set(generic_rule()) <= {"id", "allowlists"}


class CiTimingCacheRestoreKeysTests(unittest.TestCase):
    """只有主流水线的后端分片耗时缓存前缀行可通过该例外。"""

    def test_ci_timing_cache_restore_keys_are_excluded(self) -> None:
        """验证主流水线中的耗时缓存前缀恢复行被例外放行。"""
        prefixes = (
            "ci-test-timings-platform-v2-",
            "ci-test-timings-opcua-v2-",
            "ci-test-timings-opcua-v10-",
        )
        lines = [
            f"{leading}{indent}restore-keys: {prefix}{trailing}"
            for prefix in prefixes
            for indent in ("", "          ")
            for leading, trailing in (
                ("", ""),
                ("\n", ""),
                ("", "\r"),
                ("\n", "\r"),
            )
        ]
        for line in lines:
            with self.subTest(line=line):
                assert is_generic_excluded(CI_WORKFLOW, line)

    def test_ci_cache_exception_requires_path_and_whole_line(self) -> None:
        """验证缓存例外同时要求工作流路径与整行联合匹配。"""
        selected = [
            item
            for item in generic_rule()["allowlists"]
            if allows(item, CI_WORKFLOW, CACHE_RESTORE_LINE)
        ]
        assert len(selected) == 1
        assert selected[0].get("condition") == "AND"
        assert selected[0].get("regexTarget") == "line"
        assert selected[0].get("paths")
        assert selected[0].get("regexes")

    def test_other_workflow_keys_are_not_excluded(self) -> None:
        """验证工作流中的其他键名不会被缓存例外排除。"""
        keys = (
            "key:",
            "api-key:",
            "secret-key:",
            "token:",
            "restore-key:",
            "x-restore-keys:",
        )
        for key in keys:
            with self.subTest(key=key):
                assert not is_generic_excluded(
                    CI_WORKFLOW, f"          {key} ci-test-timings-opcua-v2-"
                )

    def test_cache_prefix_outside_main_ci_workflow_is_not_excluded(
        self,
    ) -> None:
        """验证主流水线之外的缓存前缀行不会被排除。"""
        paths = (
            ".github/workflows/nightly.yml",
            ".github/workflows/ci.yml.bak",
            "archive/.github/workflows/ci.yml",
            ".env.example",
            DOCUMENT,
        )
        for path in paths:
            with self.subTest(path=path):
                assert not is_generic_excluded(path, CACHE_RESTORE_LINE)

    def test_quoted_trailing_or_arbitrary_values_are_not_excluded(
        self,
    ) -> None:
        """验证带引号、尾随文本、换行或任意值的恢复行不会被排除。"""
        lines = (
            '          restore-keys: "ci-test-timings-opcua-v2-"',
            "          restore-keys: 'ci-test-timings-opcua-v2-'",
            "          restore-keys: ci-test-timings-opcua-v2-secret123",
            "          restore-keys: ci-test-timings-opcua-v2- # comment",
            "          restore-keys: ci-test-timings-other-v2-",
            "          restore-keys: ci-test-timings-opcua-v2",
            "          restore-keys: ci-test-timings-opcua-",
            "text\n" + CACHE_RESTORE_LINE,
            CACHE_RESTORE_LINE + "\ntext",
            "          restore-keys:\nci-test-timings-opcua-v2-",
            CACHE_RESTORE_LINE + "\n",
        )
        for line in lines:
            with self.subTest(line=line):
                assert not is_generic_excluded(CI_WORKFLOW, line)
