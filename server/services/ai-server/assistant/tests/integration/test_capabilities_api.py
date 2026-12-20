"""验证能力查询接口在模型未启用时的响应、鉴权与默认档位契约。"""

from collections.abc import Callable

import httpx

HeaderFactory = Callable[..., dict[str, str]]  # 身份头工厂签名

CAPABILITIES_URL = "/api/v1/assistant/capabilities"  # 能力查询接口路径


def _data(response: httpx.Response) -> dict[str, object]:
    """提取响应信封中的 data 字典。Args: response。"""
    body = response.json()
    assert isinstance(body, dict)
    payload = body["data"]
    assert isinstance(payload, dict)
    return payload


async def test_capabilities_answers_even_when_the_model_is_off(
    app_client: httpx.AsyncClient,
) -> None:
    """验证模型未启用时能力接口仍正常返回。Args: app_client。"""
    response = await app_client.get(CAPABILITIES_URL)
    assert response.status_code == 200
    assert _data(response)["is_model_enabled"] is False


async def test_capabilities_lists_the_installed_skills(
    app_client: httpx.AsyncClient,
) -> None:
    """验证能力接口返回已安装技能列表。Args: app_client。"""
    response = await app_client.get(CAPABILITIES_URL)
    skills = _data(response)["skills"]
    assert isinstance(skills, list)
    assert len(skills) > 0


async def test_capabilities_carries_a_trace_id(
    app_client: httpx.AsyncClient,
) -> None:
    """验证能力接口响应包含 trace_id。Args: app_client。"""
    response = await app_client.get(CAPABILITIES_URL)
    body = response.json()
    assert body["trace_id"]


async def test_capabilities_rejects_an_unsigned_caller(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未签名调用方被拒绝并返回 401。Args: app_client。"""
    response = await app_client.get(
        CAPABILITIES_URL, headers={"X-Auth-Sig": ""}
    )
    assert response.status_code == 401


async def test_capabilities_rejects_a_caller_without_the_code(
    app_client: httpx.AsyncClient, sign: HeaderFactory
) -> None:
    """验证缺少权限码的调用方被拒绝并返回 403。Args: app_client, sign。"""
    response = await app_client.get(
        CAPABILITIES_URL, headers=sign(["dashboard:view"])
    )
    assert response.status_code == 403


async def test_capabilities_lists_no_model_route_when_none_is_configured(
    app_client: httpx.AsyncClient,
) -> None:
    """验证未配置模型时返回空模型列表。Args: app_client。"""
    body = _data(await app_client.get(CAPABILITIES_URL))
    assert body["models"] == []
    assert body["is_model_enabled"] is False


async def test_capabilities_hands_out_a_default_effort(
    app_client: httpx.AsyncClient,
) -> None:
    """验证能力接口返回默认推理档位。Args: app_client。"""
    body = _data(await app_client.get(CAPABILITIES_URL))
    assert body["default_effort"] == "medium"
