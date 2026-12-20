"""报告 API 的出站访问、报告期展开、精确映射与有界失败。"""

import asyncio
import json
import socket
from datetime import UTC, datetime
from decimal import Decimal
from unittest.mock import AsyncMock

import httpx
import pytest
from fastapi import FastAPI
from pydantic import ValidationError
from unit.report.api_source_fakes import connection, read, source

from lib.errors.handlers import register_exception_handlers
from platform_server.apps.report.errors import (
    ReportApiReadFailed,
    ReportInvalid,
)
from platform_server.apps.report.services.api_source import (
    ApiSourceReader,
    fetch_api_sources,
)


@pytest.mark.parametrize(
    "path",
    [
        "https://evil.test/data",
        "//evil.test",
        "/../data",
        "/%2e%2e/data",
        "/%252e%252e/data",
        "/ok?token=secret",
        "/ok#fragment",
        "/\\evil",
        "/%2fmetadata",
        "/a/./b",
        "/a\nb",
    ],
)
def test_template_path_cannot_override_deployment_target(path):
    """验证模板路径不能覆盖部署目标地址。Args: path。"""
    with pytest.raises(ValidationError, match="API 路径"):
        source(path=path)


@pytest.mark.parametrize(
    "changes",
    [
        {"query": {"api_key": "secret"}},
        {"query": {"accessToken": "secret"}},
        {"method": "POST", "body": {"nested": [{"password": "secret"}]}},
        {"body": {"factory": "one"}},
        {"columns": [{"key": "x", "name": "x", "pointer": "/bad~3"}]},
    ],
)
def test_template_config_rejects_secrets_and_invalid_pointers(changes):
    """验证模板配置拒绝敏感参数与非法指针。Args: changes。"""
    with pytest.raises(ValidationError):
        source(**changes)


@pytest.mark.parametrize(
    "endpoint",
    [
        "https://user:secret@example.test",
        "http://169.254.169.254/meta",
        "http://100.100.100.200/meta",
        "http://[fd00:ec2::254]/meta",
        "http://127.0.0.1/?x=1",
        "https://example.test/#part",
    ],
)
def test_deployment_connection_rejects_metadata_and_url_secrets(endpoint):
    """验证连接地址拒绝元数据地址与内嵌凭据。Args: endpoint。"""
    with pytest.raises(ValidationError):
        connection(base_url=endpoint)


async def test_decimal_zero_null_and_json_pointer_escaping_are_preserved():
    """验证小数精度、零值、空值与 JSON 指针转义均原样保留。"""
    result = await read(
        {
            "data": [
                {"value": "9007199254740993.125"},
                {"value": 0},
                {"value": None},
            ]
        }
    )
    rows = result["api:usage"].rows
    assert [row.values["value"] for row in rows] == [
        Decimal("9007199254740993.125"),
        Decimal(0),
        None,
    ]
    assert rows[0].ts == datetime(2026, 9, 30, 16, tzinfo=UTC)
    escaped = source(
        columns=[{"key": "v", "name": "v", "pointer": "/a~1b/~0x"}]
    )
    assert (await read({"data": {"a/b": {"~x": "1.50"}}}, wanted=escaped))[
        "api:usage"
    ].rows[0].values["v"] == Decimal("1.50")


async def test_one_request_expands_offset_post_body_and_keeps_original_host():
    """验证单次请求正确展开偏移期变量并保留原始 Host 头。"""
    calls = []

    def handle(request):
        """记录请求并返回高精度数值响应。Args: request。"""
        calls.append(request)
        return httpx.Response(
            200, content=b'{"data":{"value":1.234567890123456789}}'
        )

    wanted = source(
        offset=-1,
        method="POST",
        query={"period": "{{period}}", "since": "{{start}}"},
        body={"until": "{{end}}", "nested": ["{{timezone}}"]},
    )
    result = await ApiSourceReader(
        [connection()], transport=httpx.MockTransport(handle)
    ).fetch(
        [wanted],
        "2026-10",
        "month",
        "Asia/Shanghai",
    )
    assert len(calls) == 1
    assert calls[0].url.params["period"] == "2026-09"
    assert calls[0].url.params["since"] == "2026-08-31T16:00:00.000Z"
    assert json.loads(calls[0].content) == {
        "until": "2026-09-30T16:00:00.000Z",
        "nested": ["Asia/Shanghai"],
    }
    assert calls[0].headers["host"] == "10.0.0.8"
    assert calls[0].headers["X-API-Key"] == "fixture-only-key"
    assert result["api:usage"].rows[0].values["value"] == Decimal(
        "1.234567890123456789"
    )


async def test_datetime_rows_sorted_and_scalar_text_boolean_mapping():
    """验证带时间行按时序排序且文本与布尔字段映射准确。"""
    wanted = source(
        time_pointer="/time",
        columns=[
            {
                "key": "label",
                "name": "名称",
                "pointer": "/label",
                "data_type": "text",
            },
            {
                "key": "ok",
                "name": "正常",
                "pointer": "/ok",
                "data_type": "boolean",
            },
        ],
    )
    result = await read(
        {
            "data": [
                {
                    "time": "2026-10-02T08:00:00+08:00",
                    "label": "二",
                    "ok": False,
                },
                {"time": "2026-10-01T00:00:00Z", "label": "一", "ok": True},
            ]
        },
        wanted=wanted,
    )
    assert [row.values["label"] for row in result["api:usage"].rows] == [
        "一",
        "二",
    ]
    assert result["api:usage"].rows[0].values["ok"] is True


@pytest.mark.parametrize(
    ("payload", "changes", "message"),
    [
        ({"data": {"other": 1}}, {}, "缺少"),
        ({"data": 12}, {}, "对象或数组"),
        ({"data": [{"value": 1}] * 1001}, {}, "1000 行"),
        ({"data": {"value": "NaN"}}, {}, "有限数值"),
        ({"data": {"value": True}}, {}, "类型不匹配"),
        (
            {"data": {"value": 1, "time": "2026-10-01T00:00:00"}},
            {"time_pointer": "/time"},
            "带时区",
        ),
    ],
)
async def test_response_errors_are_explicit(payload, changes, message):
    """验证非法响应抛出明确错误。Args: payload, changes, message。"""
    with pytest.raises(ReportInvalid, match=message):
        await read(payload, wanted=source(**changes))


@pytest.mark.parametrize(
    ("response", "message", "error_type"),
    [
        (
            httpx.Response(
                302, headers={"Location": "http://169.254.169.254/"}
            ),
            "HTTP 302",
            ReportApiReadFailed,
        ),
        (
            httpx.Response(401, text="token=do-not-expose"),
            "HTTP 401",
            ReportApiReadFailed,
        ),
        (
            httpx.Response(500, text="secret upstream stack"),
            "HTTP 500",
            ReportApiReadFailed,
        ),
        (httpx.Response(200, text="not JSON"), "合法 JSON", ReportInvalid),
        (httpx.Response(200, content=b"x" * 2_000_001), "2 MB", ReportInvalid),
    ],
)
async def test_network_errors_do_not_expose_response_or_follow_redirects(
    response, message, error_type
):
    """验证网络错误脱敏且不重定向。Args: response, message, error_type。"""
    requests = []

    def handle(request):
        """记录请求并返回预置异常响应。Args: request。"""
        requests.append(request)
        return response

    reader = ApiSourceReader(
        [connection()], transport=httpx.MockTransport(handle)
    )
    with pytest.raises(error_type, match=message) as caught:
        await reader.fetch([source()], "2026-10", "month", "Asia/Shanghai")
    assert len(requests) == 1
    assert "secret" not in str(caught.value)
    assert "do-not-expose" not in str(caught.value)


async def test_dns_is_validated_once_then_ip_is_pinned_with_tls_hostname(
    monkeypatch,
):
    """验证 DNS 校验后固定 IP 并保留 TLS 主机名。Args: monkeypatch。"""
    resolver = AsyncMock(
        return_value=[
            (socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.8", 443))
        ]
    )
    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolver)
    calls = []

    def handle(request):
        """记录出站请求并返回成功 JSON 响应。Args: request。"""
        calls.append(request)
        return httpx.Response(200, json={"data": {"value": 1}})

    reader = ApiSourceReader(
        [connection(base_url="https://energy.example:8443/base")],
        transport=httpx.MockTransport(handle),
    )
    await reader.fetch([source()], "2026-10", "month", "UTC")
    assert resolver.await_count == 1
    assert calls[0].url.host == "10.0.0.8"
    assert calls[0].headers["host"] == "energy.example:8443"
    assert calls[0].extensions["sni_hostname"] == "energy.example"


async def test_dns_metadata_answer_is_rejected_before_network(monkeypatch):
    """验证解析到元数据地址时在建连前被拒绝。Args: monkeypatch。"""
    resolver = AsyncMock(
        return_value=[
            (
                socket.AF_INET,
                socket.SOCK_STREAM,
                6,
                "",
                ("169.254.169.254", 443),
            )
        ]
    )
    monkeypatch.setattr(asyncio.get_running_loop(), "getaddrinfo", resolver)
    reader = ApiSourceReader(
        [connection(base_url="https://energy.example")],
        transport=httpx.MockTransport(
            lambda _: pytest.fail("blocked target was requested")
        ),
    )
    with pytest.raises(ReportInvalid, match="出站访问规则"):
        await reader.fetch([source()], "2026-10", "month", "UTC")


async def test_missing_connection_and_unknown_variables_fail_before_request():
    """验证缺失连接或未知模板变量在请求前即失败。"""
    with pytest.raises(ReportInvalid, match="未配置"):
        await ApiSourceReader([]).fetch([source()], "2026-10", "month", "UTC")
    with pytest.raises(ValidationError, match="不支持"):
        source(query={"period": "{{unknown}}"})


async def test_empty_sources_do_not_require_connection_or_network():
    """验证空数据源列表不要求连接配置或发起网络请求。"""
    assert await fetch_api_sources([], [], "2026-10", "month", "UTC") == {}


@pytest.mark.parametrize(
    "headers",
    [
        {"Host": "evil.test"},
        {"Cookie": "session=secret"},
        {"X-Key": "line\r\ninjected"},
        {"X-Key": "one", "x-key": "two"},
    ],
)
def test_connection_headers_reject_injection_routing_and_case_collisions(
    headers,
):
    """验证连接请求头拒绝注入、路由劫持与大小写冲突。Args: headers。"""
    with pytest.raises(ValidationError):
        connection(headers=headers)


async def test_root_array_and_array_pointer_are_supported_without_fake_rows():
    """验证根数组与数组索引指针被正确支持且不伪造空行。"""
    wanted = source(
        rows_pointer="",
        columns=[
            {"key": "v", "name": "v", "pointer": "/0", "data_type": "number"},
        ],
    )
    result = await read([["1.25"], [None]], wanted=wanted)
    assert [row.values["v"] for row in result["api:usage"].rows] == [
        Decimal("1.25"),
        None,
    ]
    assert (await read([], wanted=wanted))["api:usage"].rows == ()
    with pytest.raises(ReportInvalid, match="缺少"):
        await read([[]], wanted=wanted)


@pytest.mark.parametrize(
    ("content", "message"),
    [
        (b'{"data":{"value":NaN}}', "非有限数值"),
        (
            b'{"data":{"value":1e999999999999999999999999999999999}}',
            "合法 JSON",
        ),
        (b'{"data":{"value":"bad"}}', "有效数值"),
        (b'{"data":{"value":1,"time":"2026-10-40T00:00:00Z"}}', "有效时间"),
    ],
)
async def test_invalid_json_numbers_and_calendar_dates_are_rejected(
    content, message
):
    """验证非法 JSON 数值与无效日历时间被拒绝。Args: content, message。"""
    reader = ApiSourceReader(
        [connection()],
        transport=httpx.MockTransport(
            lambda _: httpx.Response(200, content=content)
        ),
    )
    wanted = source(time_pointer="/time") if b'"time"' in content else source()
    with pytest.raises(ReportInvalid, match=message):
        await reader.fetch([wanted], "2026-10", "month", "UTC")


@pytest.mark.parametrize("upstream_status", [401, 503])
async def test_upstream_failure_uses_real_http_503(upstream_status):
    """验证上游失败以真实 HTTP 503 返回且脱敏。Args: upstream_status。"""
    app = FastAPI()
    register_exception_handlers(app)
    reader = ApiSourceReader(
        [connection()],
        transport=httpx.MockTransport(
            lambda _: httpx.Response(
                upstream_status, text="private upstream body"
            )
        ),
    )

    @app.post("/preview")
    async def preview_request():
        """触发数据源读取以验证错误映射。"""
        await reader.fetch([source()], "2026-10", "month", "UTC")
        return {"status": "ok"}

    async with httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://test"
    ) as client:
        response = await client.post("/preview")
    assert response.status_code == 503
    assert response.json()["code"] == 51302
    assert str(upstream_status) in response.json()["message"]
    assert "数据来源「能耗」" in response.json()["message"]
    assert "private upstream" not in response.text


@pytest.mark.parametrize(
    ("failure", "message"),
    [
        (httpx.ConnectError("Authorization=private-token"), "连接失败"),
        (httpx.ReadTimeout("Authorization=private-token"), "取数超时"),
        (socket.gaierror("private DNS target"), "连接失败"),
    ],
)
async def test_transport_failures_are_safe_dependency_errors(failure, message):
    """验证传输异常转为安全的 503 依赖错误。Args: failure, message。"""
    calls = 0

    def handle(_request):
        """计数并抛出预置传输异常。Args: _request。"""
        nonlocal calls
        calls += 1
        raise failure

    reader = ApiSourceReader(
        [connection()], transport=httpx.MockTransport(handle)
    )
    with pytest.raises(ReportApiReadFailed, match=message) as caught:
        await reader.fetch([source()], "2026-10", "month", "UTC")
    assert caught.value.http_status == 503
    assert caught.value.code == 51302
    assert "数据来源「能耗」" in str(caught.value)
    assert "private" not in str(caught.value)
    assert calls == 1


async def test_empty_dns_answer_is_a_dependency_error(monkeypatch):
    """验证空 DNS 解析结果作为依赖错误返回。Args: monkeypatch。"""
    monkeypatch.setattr(
        asyncio.get_running_loop(), "getaddrinfo", AsyncMock(return_value=[])
    )
    reader = ApiSourceReader(
        [connection(base_url="https://energy.example")],
        transport=httpx.MockTransport(
            lambda _: pytest.fail("unresolved target was requested")
        ),
    )
    with pytest.raises(ReportApiReadFailed, match="未能解析"):
        await reader.fetch([source()], "2026-10", "month", "UTC")


# 扁平列表响应测试样例
LIST_RESPONSE = ["1.2", "2.3", "2026年11月", "增长", "5.6", "6.7", "7.8"]


def list_source(**changes):
    """构造单行扁平列表 API 数据源。Args: changes。"""
    columns = [
        {
            "key": f"item_{index + 1}",
            "name": f"取值{index + 1}",
            "pointer": f"/{index}",
            "data_type": "text" if index in (2, 3) else "number",
        }
        for index in range(len(LIST_RESPONSE))
    ]
    return source(
        rows_pointer="", row_shape="single", columns=columns, **changes
    )


async def test_flat_list_is_one_row_with_one_value_per_item():
    """验证单行扁平列表按索引逐项映射为单行多列。"""
    found = await read(LIST_RESPONSE, wanted=list_source())

    data = found["api:usage"]
    assert len(data.rows) == 1
    assert data.rows[0].values == {
        "item_1": Decimal("1.2"),
        "item_2": Decimal("2.3"),
        "item_3": "2026年11月",
        "item_4": "增长",
        "item_5": Decimal("5.6"),
        "item_6": Decimal("6.7"),
        "item_7": Decimal("7.8"),
    }


async def test_flat_list_shorter_than_mapping_fails_visibly():
    """验证扁平列表长度不足时显式报缺字段错误。"""
    with pytest.raises(ReportInvalid, match="缺少已配置的字段"):
        await read(LIST_RESPONSE[:3], wanted=list_source())


def _flat_columns(count):
    """生成指定数量的扁平列表字段映射。Args: count。"""
    return [
        {
            "key": f"item_{index + 1}",
            "name": f"第{index + 1}项",
            "pointer": f"/{index}",
        }
        for index in range(count)
    ]


async def test_flat_list_maps_up_to_300_items_and_rejects_more():
    """验证扁平列表最多支持 300 项映射并拒绝超限配置。"""
    values = list(range(300))
    wanted = source(
        rows_pointer="", row_shape="single", columns=_flat_columns(300)
    )

    found = await read(values, wanted=wanted)

    assert found["api:usage"].rows[0].values["item_300"] == Decimal("299")
    with pytest.raises(ValidationError, match="300"):
        source(columns=_flat_columns(301))


def test_connection_headers_keep_their_own_limit_of_50():
    """验证连接请求头仍维持 50 个的数量上限。"""
    headers = {f"X-H{index}": "v" for index in range(51)}
    with pytest.raises(ValidationError, match="请求头超过数量上限"):
        connection(headers=headers)


async def test_list_stays_multi_row_without_single_shape():
    """验证未声明单行形态时列表响应保持多行结构。"""
    wanted = source(
        rows_pointer="",
        columns=[{"key": "v", "name": "值", "pointer": ""}],
    )
    found = await read(["1", "2"], wanted=wanted)

    assert len(found["api:usage"].rows) == 2


async def test_date_variables_expand_in_path_query_and_body():
    """验证日期变量在路径、查询参数与请求体中均正确展开。"""
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求并返回扁平列表样例。Args: request。"""
        seen.append(request)
        return httpx.Response(200, json=LIST_RESPONSE)

    reader = ApiSourceReader(
        [connection()], transport=httpx.MockTransport(respond)
    )
    wanted = list_source(
        path="/report/{{year}}/{{month-1:M}}",
        method="POST",
        query={"last_year": "{{year-1}}", "day": "{{day}}"},
        body={"label": "{{month:YYYY年M月}}"},
    )
    await reader.fetch([wanted], "2026-01", "month", "Asia/Shanghai")

    assert seen[0].url.path.endswith("/report/2026/12")
    assert dict(seen[0].url.params) == {"last_year": "2025", "day": "01"}
    assert json.loads(seen[0].content) == {"label": "2026年1月"}


async def test_date_variables_follow_source_offset_across_new_year():
    """验证跨年偏移时日期变量随数据源偏移量更新。"""
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求并返回扁平列表样例。Args: request。"""
        seen.append(request)
        return httpx.Response(200, json=LIST_RESPONSE)

    reader = ApiSourceReader(
        [connection()], transport=httpx.MockTransport(respond)
    )
    wanted = list_source(offset=-1, query={"month": "{{month:YYYY-MM}}"})
    await reader.fetch([wanted], "2026-01", "month", "Asia/Shanghai")

    assert dict(seen[0].url.params) == {"month": "2025-12"}


async def test_path_variable_values_cannot_add_path_segments():
    """验证路径变量取值被编码且不能新增路径层级。"""
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求并返回扁平列表样例。Args: request。"""
        seen.append(request)
        return httpx.Response(200, json=LIST_RESPONSE)

    reader = ApiSourceReader(
        [connection()], transport=httpx.MockTransport(respond)
    )
    wanted = list_source(path="/zones/{{timezone}}")
    await reader.fetch([wanted], "2026-01", "month", "Asia/Shanghai")

    assert seen[0].url.raw_path.endswith(b"/zones/Asia%2FShanghai")


async def test_json_encoded_as_a_string_is_unwrapped_once():
    """验证字符串包装的 JSON 响应被解包一次后正常映射。"""
    found = await read(json.dumps(LIST_RESPONSE), wanted=list_source())

    assert found["api:usage"].rows[0].values["item_4"] == "增长"


async def test_plain_string_response_is_still_rejected():
    """验证非 JSON 普通字符串响应仍被拒绝。"""
    with pytest.raises(ReportInvalid, match="对象或数组"):
        await read("[not json", wanted=list_source())
