"""提供路由权限规则匹配、路径规范化与冗余判定能力。"""

from dataclasses import dataclass
from enum import StrEnum
from fnmatch import fnmatchcase
from urllib.parse import unquote

ANY_METHOD = "*"  # 通配 HTTP 方法


class DecisionReason(StrEnum):
    """表示路由权限判定的结果原因。"""

    GRANTED = "granted"  # 权限校验通过
    INSUFFICIENT = "insufficient_permission"  # 权限不足
    NO_RULE = "no_matching_rule"  # 未命中规则


@dataclass(frozen=True)
class RuleView:
    """表示用于权限判定的路由规则视图。"""

    path_pattern: str
    http_method: str
    permission_codes: frozenset[str]
    match_mode: str
    priority: int


@dataclass(frozen=True)
class Decision:
    """表示单次路由权限判定的结果。"""

    is_allowed: bool
    reason: DecisionReason
    rule: RuleView | None = None

    @property
    def required_codes(self) -> frozenset[str]:
        """返回命中规则所需的权限码集合。"""
        return self.rule.permission_codes if self.rule else frozenset()


def sort_key(rule: RuleView) -> tuple[int, int, str, str]:
    """生成路由规则匹配优先级排序键。

    Args: rule。
    """
    return (
        -rule.priority,
        -len(rule.path_pattern),
        rule.path_pattern,
        rule.http_method,
    )


def normalize_path(raw: str) -> str:
    """规范化待匹配的请求路径。

    Args: raw。
    """
    path = unquote(raw.split("?", 1)[0].split("#", 1)[0])
    if len(path) > 1 and path.endswith("/"):
        path = path.rstrip("/") or "/"
    return path or "/"


def find_rule(
    rules: list[RuleView], *, path: str, method: str
) -> RuleView | None:
    """查找请求路径与方法对应的首条匹配规则。

    Args: rules, path, method。
    """
    target = normalize_path(path)
    upper = method.upper()
    for rule in sorted(rules, key=sort_key):
        if rule.http_method not in (ANY_METHOD, upper):
            continue
        if fnmatchcase(target, rule.path_pattern):
            return rule
    return None


def decide(
    rules: list[RuleView],
    *,
    path: str,
    method: str,
    held_codes: frozenset[str],
) -> Decision:
    """判定已认证用户的权限码是否允许访问目标路由。

    Args: rules, path, method, held_codes。
    """
    rule = find_rule(rules, path=path, method=method)
    if rule is None:
        return Decision(is_allowed=False, reason=DecisionReason.NO_RULE)
    if not rule.permission_codes:
        return Decision(True, DecisionReason.GRANTED, rule)
    satisfied = (
        bool(rule.permission_codes & held_codes)
        if rule.match_mode == "any"
        else rule.permission_codes <= held_codes
    )
    return Decision(
        is_allowed=satisfied,
        reason=(
            DecisionReason.GRANTED if satisfied else DecisionReason.INSUFFICIENT
        ),
        rule=rule,
    )


def is_redundant(rule: RuleView, others: list[RuleView]) -> bool:
    """判断规则是否与无该规则时命中的兜底规则等效。

    Args: rule, others。
    """
    remaining = [item for item in others if item is not rule]
    fallback = find_rule(
        remaining, path=rule.path_pattern, method=_probe_method(rule)
    )
    if fallback is None:
        return False
    return (
        fallback.permission_codes == rule.permission_codes
        and fallback.match_mode == rule.match_mode
    )


def _probe_method(rule: RuleView) -> str:
    """获取用于探测兜底规则的 HTTP 方法。

    Args: rule。
    """
    return "GET" if rule.http_method == ANY_METHOD else rule.http_method
