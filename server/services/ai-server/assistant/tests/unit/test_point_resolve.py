"""验证批量点位标识解析的去重、并发上限、截断提示与未知项归类契约。"""

import asyncio
import uuid

import httpx

from ai_assistant.apps.chat.services.tools.points.resolve import (
    MAX_IN_FLIGHT,
    MAX_KEYS,
    resolve_points,
)
from ai_assistant.upstream import PlatformClient

HEADERS = {"X-Auth-User-Id": "u1", "X-Auth-Sig": "s1"}  # 测试用认证请求头
SOURCE_ID = str(uuid.uuid4())  # 主测试数据源标识
OTHER_SOURCE_ID = str(uuid.uuid4())  # 未列出的测试数据源标识


def _envelope(data: object) -> httpx.Response:
    """构造平台统一成功响应信封。

    Args: data。
    """
    return httpx.Response(
        200, json={"code": 0, "message": "ok", "trace_id": "t", "data": data}
    )


def _point(code: str, name: str, source_id: str = SOURCE_ID) -> object:
    """构造模拟点位记录字典。

    Args: code, name, source_id。
    """
    return {
        "node_key": f"{source_id}:{code}",
        "source_id": source_id,
        "code": code,
        "name": name,
        "unit": "°C",
        "data_type": "float",
    }


class _Platform:
    """提供可控点位检索响应并记录并发峰值的模拟平台。"""

    def __init__(self, known: dict[str, str]) -> None:
        """初始化模拟平台及其已知点位映射。

        Args: known。
        """
        self.known = known
        self.sources: list[object] = [{"id": SOURCE_ID, "name": "1 号机组 PLC"}]
        self.paths: list[str] = []
        self.in_flight = 0
        self.peak = 0

    async def handle(self, request: httpx.Request) -> httpx.Response:
        """处理模拟平台请求并统计并发度与请求路径。

        Args: request。
        """
        self.paths.append(request.url.path)
        self.in_flight += 1
        self.peak = max(self.peak, self.in_flight)
        await asyncio.sleep(0)
        self.in_flight -= 1
        if request.url.path.endswith("collect-sources"):
            return _envelope({"items": self.sources})
        code = request.url.params.get("q", "")
        asked_source = request.url.params.get("source_id", "")
        name = self.known.get(code)
        rows = [_point(code, name, asked_source)] if name else []
        return _envelope(
            {"items": rows, "page": 1, "size": 200, "total": len(rows)}
        )


def _client(platform: _Platform) -> PlatformClient:
    """构造连接到模拟平台的测试客户端。

    Args: platform。
    """
    client = PlatformClient(base_url="http://platform.test", timeout_s=5)
    client.use_transport(httpx.MockTransport(platform.handle))
    return client


def _key(code: str, source_id: str = SOURCE_ID) -> str:
    """拼接数据源与编码形成点位标识。

    Args: code, source_id。
    """
    return f"{source_id}:{code}"


async def test_a_batch_comes_back_as_names_units_and_a_source() -> None:
    """验证合法点位标识解析后返回完整名称、单位与数据源信息。"""
    platform = _Platform({"K1_TMT_OUT_T_PI": "1号机组出口温度"})

    body = await resolve_points(
        _client(platform), HEADERS, [_key("K1_TMT_OUT_T_PI")]
    )

    assert body["points"] == [
        {
            "node_key": _key("K1_TMT_OUT_T_PI"),
            "name": "1号机组出口温度",
            "code": "K1_TMT_OUT_T_PI",
            "unit": "°C",
            "data_type": "float",
            "source_name": "1 号机组 PLC",
        }
    ]
    assert body["unknown"] == []


async def test_a_key_the_library_never_heard_of_goes_to_unknown() -> None:
    """验证平台中不存在的点位标识被归入 unknown 列表。"""
    platform = _Platform({"K1_REAL": "真的有这个"})

    body = await resolve_points(
        _client(platform), HEADERS, [_key("K1_REAL"), _key("K1_GHOST")]
    )

    assert body["unknown"] == [_key("K1_GHOST")]
    assert [one["node_key"] for one in body["points"]] == [_key("K1_REAL")]


async def test_a_key_nobody_can_parse_does_not_sink_the_whole_batch() -> None:
    """验证非法格式标识直接归入 unknown 且不影响同批合法项。"""
    platform = _Platform({"K1_REAL": "真的有这个"})

    body = await resolve_points(
        _client(platform), HEADERS, ["随手写的", _key("K1_REAL")]
    )

    assert body["unknown"] == ["随手写的"]
    assert len(body["points"]) == 1
    assert sum(1 for one in platform.paths if "collect-points" in one) == 1


async def test_too_many_keys_are_cut_and_the_note_says_it_out_loud() -> None:
    """验证超出上限时截断请求并在说明中标明总数与上限。"""
    platform = _Platform({f"C{index}": f"点位{index}" for index in range(60)})

    body = await resolve_points(
        _client(platform), HEADERS, [_key(f"C{index}") for index in range(60)]
    )

    assert len(body["points"]) == MAX_KEYS
    assert "60" in str(body["note"])
    assert str(MAX_KEYS) in str(body["note"])


async def test_the_same_key_twice_costs_one_round_trip() -> None:
    """验证重复传入同一标识仅发起一次上游查询。"""
    platform = _Platform({"K1_REAL": "真的有这个"})

    body = await resolve_points(
        _client(platform), HEADERS, [_key("K1_REAL"), _key("K1_REAL")]
    )

    assert len(body["points"]) == 1
    assert sum(1 for one in platform.paths if "collect-points" in one) == 1


async def test_a_full_batch_goes_out_concurrently_not_one_by_one() -> None:
    """验证批量解析并发执行且并发度不超过规定上限。"""
    platform = _Platform({f"C{index}": f"点位{index}" for index in range(50)})

    await resolve_points(
        _client(platform), HEADERS, [_key(f"C{index}") for index in range(50)]
    )

    assert platform.peak > 1
    assert platform.peak <= MAX_IN_FLIGHT


async def test_nothing_asked_touches_nothing_upstream() -> None:
    """验证未提供点位标识时不发起任何上游请求并返回提示。"""
    platform = _Platform({})

    body = await resolve_points(_client(platform), HEADERS, None)

    assert body == {"points": [], "unknown": [], "note": "没给 node_key"}
    assert platform.paths == []


async def test_an_all_unknown_batch_skips_the_source_lookup() -> None:
    """验证全部点位均未命中时跳过数据源列表查询。"""
    platform = _Platform({})

    await resolve_points(_client(platform), HEADERS, [_key("K1_GHOST")])

    assert not any("collect-sources" in one for one in platform.paths)


async def test_a_point_from_an_unlisted_source_still_comes_back() -> None:
    """验证点位所属数据源不在清单中时仍返回点位信息且源名为空。"""
    platform = _Platform({"K9_X": "别处的点位"})

    body = await resolve_points(
        _client(platform), HEADERS, [_key("K9_X", OTHER_SOURCE_ID)]
    )

    assert body["unknown"] == []
    found = body["points"]
    assert isinstance(found, list)
    assert found[0]["name"] == "别处的点位"
    assert found[0]["source_name"] is None


async def test_a_junk_row_in_the_source_list_does_not_sink_the_answer() -> None:
    """验证数据源列表含异常项时不影响点位解析结果返回。"""
    platform = _Platform({"K1_REAL": "真的有这个"})
    platform.sources = ["这不是一行", {"id": SOURCE_ID}]

    body = await resolve_points(_client(platform), HEADERS, [_key("K1_REAL")])

    found = body["points"]
    assert isinstance(found, list)
    assert found[0]["source_name"] is None
