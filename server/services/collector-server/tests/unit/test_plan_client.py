"""验证拉取采集计划的鉴权、信封解析、失败收敛与超时边界。"""

import asyncio

import httpx
import pytest

from collector_server.apps.collect.errors import PlanUnavailable
from collector_server.apps.collect.plan.client import PLAN_PATH, PlanClient

SERVICE_KEY = "collector-test-service-key-0123456789ab"  # 测试用服务密钥
PLAN_BODY = {  # 合法采集计划响应体样例
    "code": 0,
    "message": "ok",
    "data": {
        "version": "v7",
        "sources": [
            {
                "source_id": "0192f000-0000-7000-8000-000000000001",
                "code": "line-1",
                "protocol": "opcua",
                "endpoint": "opc.tcp://127.0.0.1:4840/line-1",
                "read_mode": "subscribe",
                "points": [
                    {
                        "point_code": "outlet_temp",
                        "address": "ns=2;s=Temp1",
                        "sampling_interval_ms": 1000,
                    }
                ],
            }
        ],
    },
}


def _client(handler: object, *, timeout_s: float = 5.0) -> PlanClient:
    """构造挂载模拟传输层的 PlanClient。Args: handler, timeout_s。"""
    made = PlanClient(
        base_url="http://platform-server:8005",
        service_key=SERVICE_KEY,
        timeout_s=timeout_s,
    )
    made._transport = httpx.MockTransport(handler)
    return made


async def test_plan_is_read_out_of_the_envelope_data() -> None:
    """验证能从统一信封 data 中解析采集计划。"""
    made = _client(lambda _request: httpx.Response(200, json=PLAN_BODY))
    plan = await made.fetch()
    assert plan.version == "v7"
    assert plan.sources[0].points[0].point_code == "outlet_temp"


async def test_request_goes_to_the_internal_path_with_the_service_key() -> None:
    """验证请求携带服务密钥并发送至内部计划路径。"""
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        """记录请求并返回合法计划响应。Args: request。"""
        seen.append(request)
        return httpx.Response(200, json=PLAN_BODY)

    await _client(handler).fetch()
    assert seen[0].url.path == PLAN_PATH
    assert seen[0].headers["X-Service-Key"] == SERVICE_KEY


@pytest.mark.parametrize(
    "status", [401, 500, 503], ids=["denied", "boom", "down"]
)
async def test_error_status_becomes_plan_unavailable(status: int) -> None:
    """验证非成功 HTTP 状态码收敛为 PlanUnavailable。Args: status。"""
    made = _client(lambda _request: httpx.Response(status, json={}))
    with pytest.raises(PlanUnavailable):
        await made.fetch()


@pytest.mark.parametrize("code", [1, 50321, False, "0"])
async def test_a_non_success_envelope_cannot_return_an_old_plan(
    code: object,
) -> None:
    """验证非零或异常类型的业务状态码被拒绝。Args: code。"""
    made = _client(
        lambda _request: httpx.Response(200, json={**PLAN_BODY, "code": code})
    )
    with pytest.raises(PlanUnavailable):
        await made.fetch()


async def test_a_plan_without_a_status_code_is_rejected() -> None:
    """验证缺少业务状态码的响应被拒绝。"""
    made = _client(
        lambda _request: httpx.Response(200, json={"data": PLAN_BODY["data"]})
    )
    with pytest.raises(PlanUnavailable):
        await made.fetch()


async def test_malformed_body_becomes_plan_unavailable() -> None:
    """验证格式非法的响应体收敛为 PlanUnavailable。"""
    made = _client(
        lambda _request: httpx.Response(200, json={"data": {"version": ""}})
    )
    with pytest.raises(PlanUnavailable):
        await made.fetch()


async def test_transport_failure_becomes_plan_unavailable() -> None:
    """验证网络传输异常收敛为 PlanUnavailable。"""

    def handler(request: httpx.Request) -> httpx.Response:
        """抛出模拟连接失败异常。Args: request。"""
        raise httpx.ConnectError("连不上", request=request)

    with pytest.raises(PlanUnavailable):
        await _client(handler).fetch()


async def test_the_full_plan_request_stays_within_its_time_budget() -> None:
    """验证计划拉取超时后抛出 PlanUnavailable。"""

    async def handler(_request: httpx.Request) -> httpx.Response:
        """永久挂起请求以触发超时。Args: _request。"""
        await asyncio.Event().wait()
        return httpx.Response(200, json=PLAN_BODY)

    made = _client(handler, timeout_s=0.01)
    with pytest.raises(PlanUnavailable):
        async with asyncio.timeout(1):
            await made.fetch()
