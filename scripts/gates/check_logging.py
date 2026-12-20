#!/usr/bin/env python3
"""校验日志事件名、脱敏字段、存活探针隔离与队列链路追踪约束。"""

from __future__ import annotations

import ast
from pathlib import Path

from _report import Violation, at, functions, main, parse, python_sources

LOG_METHODS = frozenset(  # 需检查的日志方法名集合
    {"debug", "info", "warning", "warn", "error", "critical"}
)
SENSITIVE = frozenset(  # 禁止写入日志的敏感字段名集合
    {
        "password",
        "passwd",
        "pwd",
        "secret",
        "token",
        "access_token",
        "refresh_token",
        "jwt",
        "api_key",
        "apikey",
        "authorization",
        "credential",
        "credentials",
        "private_key",
        "dsn",
        "connection_string",
        "phone",
        "mobile",
        "email",
        "id_card",
        "ssn",
    }
)
# 禁止整段写入日志的大体量字段集合
BULK_FIELDS = frozenset({"body", "request_body", "response_body", "raw"})
# 存活探针函数名集合
LIVENESS_NAMES = frozenset({"health", "healthz", "liveness", "live"})
DEPENDENCY_HINTS = frozenset(  # 依赖访问关键字集合
    {"session", "redis", "cache", "engine", "execute", "pool", "probe", "db"}
)
STREAM_WRITES = frozenset({"xadd", "publish", "lpush", "rpush"})  # 队列投递方法


def _log_calls(tree: ast.Module) -> list[ast.Call]:
    """收集模块内对日志器对象的调用节点。

    Args: tree。
    """
    found: list[ast.Call] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        target = node.func
        if not isinstance(target, ast.Attribute):
            continue
        if target.attr not in LOG_METHODS:
            continue
        receiver = target.value
        name = receiver.id if isinstance(receiver, ast.Name) else ""
        if "log" in name.lower():
            found.append(node)
    return found


def check_event_is_a_literal() -> list[Violation]:
    """校验日志事件名均为稳定字符串字面量。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for call in _log_calls(tree):
            if not call.args:
                continue
            event = call.args[0]
            if isinstance(event, ast.Constant) and isinstance(event.value, str):
                continue
            found.append(
                Violation(
                    "日志 event 必须是稳定字面量",
                    at(path, call.lineno),
                    '可变部分进字段：event="login_failed", user_id=…',
                )
            )
    return found


def check_no_secrets_in_logs() -> list[Violation]:
    """校验日志调用未携带敏感信息或完整报文体字段。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for call in _log_calls(tree):
            found.extend(_sensitive_fields(path, call))
    return found


def _sensitive_fields(path: Path, call: ast.Call) -> list[Violation]:
    """检查单次日志调用的关键字参数是否包含敏感或大体量字段。

    Args: path, call。
    """
    found: list[Violation] = []
    for keyword in call.keywords:
        name = (keyword.arg or "").lower()
        if name in SENSITIVE:
            found.append(
                Violation(
                    "密钥与 PII 不许进日志",
                    at(path, call.lineno),
                    f"{name}；记指纹或内部 id",
                )
            )
        elif name in BULK_FIELDS:
            found.append(
                Violation(
                    "请求体全文不许进日志",
                    at(path, call.lineno),
                    f"{name}；只记必要字段并设长度上限",
                )
            )
    return found


def check_liveness_touches_nothing() -> list[Violation]:
    """校验存活探针未访问任何外部依赖。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for node in functions(tree):
            if node.name.lower() not in LIVENESS_NAMES:
                continue
            found.extend(_dependency_reads(path, node))
    return found


def _dependency_reads(path: Path, node: ast.AST) -> list[Violation]:
    """检查探针函数内是否包含异步等待或外部依赖访问。

    Args: path, node。
    """
    hits: set[str] = set()
    for child in ast.walk(node):
        if isinstance(child, ast.Await):
            hits.add("await")
        elif (
            isinstance(child, ast.Name) and child.id.lower() in DEPENDENCY_HINTS
        ):
            hits.add(child.id)
        elif (
            isinstance(child, ast.Attribute) and child.attr in DEPENDENCY_HINTS
        ):
            hits.add(child.attr)
    if not hits:
        return []
    return [
        Violation(
            "liveness 不许查依赖",
            at(path, getattr(node, "lineno", 0)),
            f"{'、'.join(sorted(hits))}；就绪判断放 /ready",
        )
    ]


def check_queue_envelope_carries_traceparent() -> list[Violation]:
    """校验投递队列消息的函数均携带 traceparent 上下文。"""
    found: list[Violation] = []
    for path in python_sources():
        tree = parse(path)
        if tree is None:
            continue
        for node in functions(tree):
            if not _writes_to_stream(node):
                continue
            if "traceparent" in ast.dump(node):
                continue
            found.append(
                Violation(
                    "队列消息信封必须带 traceparent",
                    at(path, node.lineno),
                    f"{node.name} 投递消息但未带 traceparent",
                )
            )
    return found


def _writes_to_stream(node: ast.AST) -> bool:
    """判断函数体内是否调用了消息队列投递接口。

    Args: node。
    """
    for child in ast.walk(node):
        if not isinstance(child, ast.Call):
            continue
        target = child.func
        if isinstance(target, ast.Attribute) and target.attr in STREAM_WRITES:
            return True
    return False


CHECKS = (  # 本门禁启用的全部检查项
    check_event_is_a_literal,
    check_no_secrets_in_logs,
    check_liveness_touches_nothing,
    check_queue_envelope_carries_traceparent,
)


if __name__ == "__main__":
    raise SystemExit(main("可观测性检查", CHECKS))
