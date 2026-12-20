"""验证幂等键派生的确定性、空键忽略与超长拒绝契约。"""

import hashlib
import json

import pytest
from unit.source_fakes import InMemoryStream

from platform_server.apps.report.errors import ReportInvalid
from platform_server.apps.report.services.render_service import (
    RenderContext,
    request_identity,
)


def context(key: str | None) -> RenderContext:
    """构造带指定幂等键的渲染上下文。

    Args: key。
    """
    return RenderContext(
        actor="author",
        stream=InMemoryStream(),
        timezone="UTC",
        idempotency_key=key,
    )


def test_the_identity_is_pinned_to_the_stored_formula() -> None:
    """验证幂等键与摘要的派生结果符合既定公式。"""
    payload: dict[str, object] = {"period": "2026-08", "template_id": "t"}
    identity = request_identity(payload, context("k1"), "render")
    assert identity == (
        hashlib.sha256(b"author:render:k1").hexdigest(),
        hashlib.sha256(
            json.dumps(payload, sort_keys=True).encode()
        ).hexdigest(),
    )


def test_no_key_means_no_identity() -> None:
    """验证未提供幂等键时不生成请求标识。"""
    assert request_identity({}, context(None), "render") is None


def test_an_overlong_key_is_refused() -> None:
    """验证超长幂等键会被拒绝。"""
    with pytest.raises(ReportInvalid):
        request_identity({}, context("x" * 201), "import")
