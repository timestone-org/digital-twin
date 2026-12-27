"""验证 MCP 写工具策略校验、授权判定与目标资源身份透传契约。"""

import json
import uuid

import httpx
import pytest

from ai_assistant.apps.chat.services.tools.mcp_policy import (
    authorize,
    policies_of,
    policy_of,
)
from ai_assistant.mcp_settings import parse_write_policies
from ai_assistant.settings import Settings
from ai_assistant.upstream import PlatformClient

NAME = "mcp.synthetic.update_label"  # 示例写工具规范名
POLICY: dict[str, object] = {  # 示例写工具授权策略
    "required_codes": ["dashboard:view", "dashboard:edit"],
    "target_parameter": "dashboard_id",
    "impact": "更新指定大屏标签",
}


def test_missing_policy_stays_closed(settings: Settings) -> None:
    """验证缺少授权策略的写工具默认保持拒绝状态。

    Args: settings。
    """
    allowed = settings.model_copy(
        update={"mcp_write_allowed": json.dumps([NAME])}
    )
    assert policy_of(allowed, NAME) is None
    assert (
        authorize(None, frozenset({"dashboard:view", "dashboard:edit"}))
        is False
    )


@pytest.mark.parametrize(
    "codes",
    [
        ["assistant:use"],
        ["assistant:manage"],
        ["llm:manage"],
        ["collect:view", "collect:operate"],
        ["unknown:write"],
        [],
    ],
)
def test_unknown_or_device_permissions_are_rejected(codes: list[str]) -> None:
    """验证非法的业务权限或设备权限配置会被拒绝。

    Args: codes。
    """
    body = {NAME: {**POLICY, "required_codes": codes}}
    with pytest.raises(ValueError, match="业务查看与写权限对"):
        parse_write_policies(json.dumps(body))


@pytest.mark.parametrize(
    "name",
    [
        "mcp.a/b.write",
        "mcp.a__b.write",
        "mcp..write",
        "mcp." + "a" * 70 + ".write",
    ],
)
def test_invalid_tool_policy_names_are_rejected(name: str) -> None:
    """验证不符合规范的工具策略名称会被拒绝。

    Args: name。
    """
    with pytest.raises(ValueError, match="规范工具名"):
        parse_write_policies(json.dumps({name: POLICY}))


def test_current_policy_requires_real_business_codes(
    settings: Settings,
) -> None:
    """验证授权判定要求调用方具备策略声明的真实业务权限。

    Args: settings。
    """
    configured = Settings.model_validate(
        {
            **settings.model_dump(),
            "mcp_write_allowed": json.dumps([NAME]),
            "mcp_write_policies": json.dumps({NAME: POLICY}),
        }
    )
    policy = policy_of(configured, NAME)
    assert policy is not None
    assert policy.resource_kind == "dashboard"
    assert authorize(policy, frozenset({"assistant:manage"})) is False
    assert authorize(policy, None) is False
    assert (
        authorize(policy, frozenset({"dashboard:view", "dashboard:edit"}))
        is True
    )
    assert policy_of(configured, "mcp.synthetic.other") is None


def test_invalid_policy_refuses_startup_and_bypassed_validation_denies(
    settings: Settings,
) -> None:
    """验证无效策略阻止配置校验通过且运行时按未授权处理。

    Args: settings。
    """
    with pytest.raises(ValueError, match="Invalid JSON"):
        Settings.model_validate(
            {**settings.model_dump(), "mcp_write_policies": "not-json"}
        )
    changed = settings.model_copy(
        update={
            "mcp_write_allowed": json.dumps([NAME]),
            "mcp_write_policies": "not-json",
        }
    )
    assert policy_of(changed, NAME) is None


@pytest.mark.parametrize(
    ("kind", "path"),
    [
        ("dashboard", "dashboards"),
        ("dataset", "dataset-tables"),
        ("report", "report-templates"),
    ],
)
async def test_resource_validator_forwards_actual_user_identity(
    kind: str, path: str
) -> None:
    """验证目标资源校验请求会透传实际调用用户身份。

    Args: kind, path。
    """
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录收到的请求并返回模拟成功响应。

        Args: request。
        """
        seen.append(request)
        return httpx.Response(200, json={"data": {"name": "测试资源"}})

    client = PlatformClient(base_url="http://platform.test", timeout_s=1)
    client.use_transport(httpx.MockTransport(handler))
    target = str(uuid.uuid4())
    await client.read_mcp_target(
        {"X-Auth-User-Id": "actual-user"}, kind, target
    )
    assert (
        str(seen[0].url)
        == f"http://platform.test/api/v1/platform/{path}/{target}"
    )
    assert seen[0].headers["X-Auth-User-Id"] == "actual-user"
    await client.close()


async def test_malformed_target_never_reaches_platform() -> None:
    """验证非法格式的目标标识不会向平台发起请求。"""
    client = PlatformClient(base_url="http://platform.test", timeout_s=1)
    client.use_transport(
        httpx.MockTransport(lambda _request: pytest.fail("must not dispatch"))
    )
    with pytest.raises(ValueError, match="UUID"):
        await client.read_mcp_target({}, "dashboard", "../admin")
    await client.close()


def test_policy_cache_returns_isolated_copies_and_tracks_updates(
    settings: Settings,
) -> None:
    """验证写策略与白名单缓存隔离调用方修改并随配置值更新。

    Args: settings。
    """
    raw_policies = json.dumps({NAME: POLICY})
    configured = settings.model_copy(
        update={
            "mcp_write_allowed": json.dumps([NAME]),
            "mcp_write_policies": raw_policies,
        }
    )
    first_raw = parse_write_policies(raw_policies)
    first_raw.clear()
    assert NAME in parse_write_policies(raw_policies)
    first_policies = policies_of(configured)
    first_policies.clear()
    assert NAME in policies_of(configured)
    assert configured.mcp_write_names() == frozenset({NAME})
    updated = configured.model_copy(
        update={"mcp_write_allowed": json.dumps([])}
    )
    assert updated.mcp_write_names() == frozenset()
    assert policy_of(updated, NAME) is None
