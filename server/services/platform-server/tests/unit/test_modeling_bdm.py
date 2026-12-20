"""BDM 取数的单标识请求、分页、时间对齐及失败闭合。"""

import asyncio
import json
import uuid
from collections.abc import AsyncIterator, Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from contextlib import asynccontextmanager
from dataclasses import replace
from datetime import UTC, datetime

import httpx
import pytest
from pydantic import SecretStr, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from platform_server.apps.modeling.operators.base import PREFETCHED_KEY
from platform_server.apps.modeling.operators.bdm import (
    BdmSource,
    BdmSourceConfig,
)
from platform_server.apps.modeling.operators.frame import Frame
from platform_server.apps.modeling.schemas.graph import PipelineGraph
from platform_server.apps.modeling.services import bdm_frame, run_dispatch
from platform_server.apps.modeling.services.bdm_client import (
    BdmClient,
    BdmConnection,
    BdmReadFailed,
)
from platform_server.apps.modeling.services.bdm_frame import load_frame
from platform_server.apps.modeling.services.run_pool import (
    NodePool,
    PooledRunner,
)

NOW = datetime(2026, 10, 26, tzinfo=UTC)  # 测试基准 UTC 时间
SECRET = "test-bdm-credential-" + "x" * 32  # 测试用伪造凭据


@pytest.fixture
def frame_pool() -> Iterator[NodePool]:
    """提供测试用数据帧组装执行池并在结束时关闭。"""
    pool = NodePool(factory=lambda: ThreadPoolExecutor(max_workers=1))
    try:
        yield pool
    finally:
        pool.shutdown()


def connection() -> BdmConnection:
    """构造测试用 BDM 连接配置。"""
    return BdmConnection(
        base_url="https://bdm.example.test",
        api_key=SecretStr(SECRET),
        timezone="Asia/Shanghai",
        timeout_s=1,
        load_timeout_s=5,
    )


def config(**overrides: object) -> BdmSourceConfig:
    """构造带覆盖项的 BDM 数据源配置。Args: overrides。"""
    values: dict[str, object] = {
        "kind": "point",
        "identifiers": ["p1", "p2"],
        "since": "2026-10-24T16:00:00Z",
        "until": "2026-10-25T16:00:00Z",
        "row_limit": 10,
    }
    return BdmSourceConfig.model_validate(values | overrides)


def success(data: object) -> httpx.Response:
    """构造成功的 BDM 响应信封。Args: data。"""
    return httpx.Response(
        200, json={"code": 200, "message": "ok", "data": data}
    )


async def test_single_identifiers_are_paged_and_aligned_in_utc(
    frame_pool: NodePool,
) -> None:
    """验证单标识分页请求及按 UTC 时间对齐结果。Args: frame_pool。"""
    seen: list[tuple[str, int]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """校验单标识请求并返回分页样本。Args: request。"""
        assert request.headers["X-API-Key"] == SECRET
        assert "traceparent" in request.headers
        query = json.loads(request.content)
        assert len(query["pointIds"]) == 1
        identifier = query["pointIds"][0]
        offset = query["offset"]
        seen.append((identifier, offset))
        assert query["startTime"] == "2026-10-25 00:00:00"
        assert query["endTime"] == "2026-10-26 00:00:00"
        samples = {
            ("p1", 0): [{"ct": "2026-10-25 01:00:00", "value": 12}],
            ("p1", 1): [{"ct": "2026-10-25 00:00:00", "value": None}],
            ("p2", 0): [{"ct": "2026-10-25 00:00:00", "value": "3.5"}],
        }[(identifier, offset)]
        series: dict[str, object] = {
            "pointId": identifier,
            "code": identifier,
            "name": identifier,
            "tableType": "Tech",
            "samples": samples,
        }
        if identifier == "p1" and offset == 0:
            series["nextOffset"] = 1
        return success({"kind": "point", "series": [series]})

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(client, config(), now=NOW, pool=frame_pool)
    assert seen == [("p1", 0), ("p1", 1), ("p2", 0)]
    assert frame.keys == ("p1", "p2")
    assert frame.rows == ((None, 3.5), (12.0, None))
    assert frame.index == (1792857600000, 1792861200000)
    assert not frame.provenance.is_truncated
    operator = BdmSource(config())
    assert operator.run({PREFETCHED_KEY: frame})["frame"] is frame
    assert operator.report()


async def test_redirects_are_rejected_without_forwarding_credentials(
    frame_pool: NodePool,
) -> None:
    """验证重定向被拒绝且不泄露凭据。Args: frame_pool。"""
    seen: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求并返回重定向响应。Args: request。"""
        seen.append(str(request.url))
        return httpx.Response(302, headers={"Location": "https://other.test/"})

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed) as caught:
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )
    assert len(seen) == 1
    assert SECRET not in str(caught.value)


@pytest.mark.parametrize("identifiers", [[], [""], ["p1", "p1"]])
def test_invalid_identifiers_are_rejected(identifiers: list[str]) -> None:
    """验证非法标识列表会被配置校验拒绝。Args: identifiers。"""
    with pytest.raises(ValidationError):
        config(identifiers=identifiers)


def series_response(
    samples: list[dict[str, object]], **extra: object
) -> httpx.Response:
    """构造单序列点位响应。Args: samples, extra。"""
    return success(
        {
            "kind": "point",
            "series": [
                {
                    "pointId": "p1",
                    "code": "P1",
                    "name": "温度",
                    "samples": samples,
                    **extra,
                }
            ],
        }
    )


async def test_latest_rows_are_retained_and_truncation_is_visible(
    frame_pool: NodePool,
) -> None:
    """验证超限保留最新样本并标记截断状态。Args: frame_pool。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """校验行数上限并返回两条样本。Args: request。"""
        assert json.loads(request.content)["limit"] == 2
        return series_response(
            [
                {"ct": "2026-10-25 01:00:00", "value": "12"},
                {"ct": "2026-10-25 00:00:00", "value": "11"},
            ]
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(
            client,
            config(identifiers=["p1"], row_limit=1),
            now=NOW,
            pool=frame_pool,
        )
    assert frame.rows == ((12.0,),)
    assert frame.provenance.is_truncated


async def test_invalid_numbers_become_missing_and_are_counted(
    frame_pool: NodePool,
) -> None:
    """验证非法数值转为缺失值并计入转换失败数。Args: frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回包含非法与缺失值的样本序列。Args: _request。"""
        return series_response(
            [
                {"ct": "2026-10-25 03:00:00", "value": "bad"},
                {"ct": "2026-10-25 02:00:00", "value": "NaN"},
                {"ct": "2026-10-25 01:00:00", "value": None},
                {"ct": "2026-10-25 00:00:00", "value": 0},
            ]
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(
            client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
        )
    assert frame.rows == ((0.0,), (None,), (None,), (None,))
    assert frame.columns[0].coerce_failed == 2


async def test_identical_duplicates_are_deduplicated(
    frame_pool: NodePool,
) -> None:
    """验证相同时间戳且值一致的重复样本会被去重。Args: frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回同值重复样本。Args: _request。"""
        return series_response(
            [
                {"ct": "2026-10-25 00:00:00", "value": 1},
                {"ct": "2026-10-25 00:00:00", "value": 1},
            ]
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(
            client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
        )
    assert frame.rows == ((1.0,),)


async def test_conflicting_duplicate_timestamps_fail_closed(
    frame_pool: NodePool,
) -> None:
    """验证同时间戳不同值会显式失败。Args: frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回同时间戳冲突样本。Args: _request。"""
        return series_response(
            [
                {"ct": "2026-10-25 00:00:00", "value": 1},
                {"ct": "2026-10-25 00:00:00", "value": 2},
            ]
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="冲突值"):
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )


@pytest.mark.parametrize("offset", [0, 100_001])
async def test_invalid_pagination_is_rejected(
    offset: int, frame_pool: NodePool
) -> None:
    """验证非法分页偏移会被拒绝。Args: offset, frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回带指定下一页偏移的响应。Args: _request。"""
        return series_response(
            [{"ct": "2026-10-25 00:00:00", "value": 1}], nextOffset=offset
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="分页"):
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )


@pytest.mark.parametrize("status", [400, 401, 403, 404, 500, 503])
async def test_upstream_errors_do_not_expose_body_or_credential(
    status: int, frame_pool: NodePool
) -> None:
    """验证上游错误不泄露响应体或凭据。Args: status, frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回包含凭据字样的错误响应。Args: _request。"""
        return httpx.Response(status, json={"code": status, "message": SECRET})

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed) as caught:
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )
    assert SECRET not in str(caught.value)


@pytest.mark.parametrize(
    "payload",
    [
        {"code": 500, "data": {}},
        {"code": 200, "data": {}},
        {"code": 200, "data": {"kind": "point", "series": []}},
    ],
)
async def test_http_200_is_not_enough(
    payload: dict[str, object], frame_pool: NodePool
) -> None:
    """验证 HTTP 200 下异常业务信封仍被拒绝。Args: payload, frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回预设业务信封响应。Args: _request。"""
        return httpx.Response(200, json=payload)

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed):
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )


async def test_text_values_and_empty_series_are_preserved(
    frame_pool: NodePool,
) -> None:
    """验证文本序列值与空序列缺失占位被保留。Args: frame_pool。"""

    def respond(request: httpx.Request) -> httpx.Response:
        """返回文本值或空样本序列。Args: request。"""
        identifier = json.loads(request.content)["propertyIds"][0]
        return success(
            {
                "kind": "raw",
                "series": [
                    {
                        "propertyId": identifier,
                        "nodeName": "空压机",
                        "propertyName": "状态",
                        "samples": (
                            [{"ct": "2026-10-25 00:00:00", "value": "运行"}]
                            if identifier == "p1"
                            else []
                        ),
                    }
                ],
            }
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(
            client,
            config(kind="raw", value_type="string"),
            now=NOW,
            pool=frame_pool,
        )
    assert frame.rows == (("运行", None),)
    assert frame.columns[0].name == "空压机 · 状态"
    assert frame.columns[0].dtype == "string"


@pytest.mark.parametrize(
    ("granularity", "ct"), [("day", "2026-10-25"), ("month", "2026-10")]
)
async def test_formula_series_are_requested_singly(
    granularity: str, ct: str, frame_pool: NodePool
) -> None:
    """验证公式序列逐个标识请求并对齐。

    Args: granularity, ct, frame_pool。
    """
    identifiers: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """校验单标识公式请求并返回样本。Args: request。"""
        payload = json.loads(request.content)
        assert len(payload["codes"]) == 1
        assert "offset" not in payload
        identifier = payload["codes"][0]
        identifiers.append(identifier)
        return success(
            {
                "kind": "formula",
                "series": [
                    {
                        "code": identifier,
                        "name": identifier,
                        "samples": [
                            {"ct": ct, "value": 4 if identifier == "p1" else 8}
                        ],
                    }
                ],
            }
        )

    options = config(
        kind="formula", granularity=granularity, since="2026-09-30T16:00:00Z"
    )
    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(client, options, now=NOW, pool=frame_pool)
    assert identifiers == ["p1", "p2"]
    assert frame.rows == ((4.0, 8.0),)


async def test_history_windows_are_split_into_seven_day_segments(
    frame_pool: NodePool,
) -> None:
    """验证历史查询窗口按七天分段请求。Args: frame_pool。"""
    windows: list[tuple[str, str]] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求时间窗口并返回空序列。Args: request。"""
        payload = json.loads(request.content)
        windows.append((payload["startTime"], payload["endTime"]))
        return series_response([])

    options = config(identifiers=["p1"], since="2026-10-17T16:00:00Z")
    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(client, options, now=NOW, pool=frame_pool)
    assert windows == [
        ("2026-10-19 00:00:00", "2026-10-26 00:00:00"),
        ("2026-10-18 00:00:00", "2026-10-19 00:00:00"),
    ]
    assert frame.rows == ()


async def test_oversized_response_is_rejected(frame_pool: NodePool) -> None:
    """验证超过大小上限的响应会被拒绝。Args: frame_pool。"""

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回超长 JSON 响应体。Args: _request。"""
        return httpx.Response(
            200,
            content=b" " * 2_000_001,
            headers={"content-type": "application/json"},
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="大小上限"):
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )


async def test_transport_timeout_is_explicit_and_is_not_retried(
    frame_pool: NodePool,
) -> None:
    """验证传输超时显式报错、不重试且不泄露凭据。Args: frame_pool。"""
    requests: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """记录请求方法并抛出读超时。Args: request。"""
        requests.append(request.method)
        raise httpx.ReadTimeout(SECRET)

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="超时") as caught:
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )
    assert SECRET not in str(caught.value)
    assert requests == ["POST"]


class TrackedSessions:
    """记录数据库会话是否处于活动状态的测试会话工厂。"""

    def __init__(self) -> None:
        """初始化会话活动标记。"""
        self.is_active = False

    @asynccontextmanager
    async def session(self) -> AsyncIterator[AsyncSession]:
        """提供异步会话并在进出时更新活动标记。"""
        self.is_active = True
        try:
            async with AsyncSession() as session:
                yield session
        finally:
            self.is_active = False


async def test_external_requests_happen_after_the_database_session_closes(
    monkeypatch: pytest.MonkeyPatch, frame_pool: NodePool
) -> None:
    """验证外部请求在数据库会话关闭后发起。Args: monkeypatch, frame_pool。"""
    sessions = TrackedSessions()

    def respond(_request: httpx.Request) -> httpx.Response:
        """断言会话已关闭并返回空序列。Args: _request。"""
        assert not sessions.is_active
        return series_response([])

    def client(options: BdmConnection) -> BdmClient:
        """创建绑定模拟传输的 BDM 客户端。Args: options。"""
        return BdmClient(options, transport=httpx.MockTransport(respond))

    monkeypatch.setattr(bdm_frame, "BdmClient", client)
    graph = PipelineGraph.model_validate(
        {
            "format_version": "1.0",
            "edges": [],
            "nodes": [
                {
                    "id": "source",
                    "operator": "bdm_source",
                    "config": config(identifiers=["p1"]).model_dump(),
                    "position": {"left": 0, "top": 0},
                }
            ],
        }
    )
    claimed = run_dispatch._Claimed(
        graph=graph,
        is_redelivery=False,
        pipeline_id=uuid.UUID(int=1),
        is_keeping_frames=False,
    )
    sources = await run_dispatch._load_sources(
        sessions,
        claimed,
        run_dispatch.DispatchOptions(
            runner=PooledRunner(frame_pool, timeout_s=5),
            tz_offset_minutes=480,
            bdm_connection=connection(),
            pool=frame_pool,
        ),
    )
    assert sources.frames["source"].rows == ()
    assert sources.failures == {}


async def test_frame_assembly_shares_the_load_timeout(
    monkeypatch: pytest.MonkeyPatch, frame_pool: NodePool
) -> None:
    """验证数据帧组装共享加载总超时预算。Args: monkeypatch, frame_pool。"""
    entered = asyncio.Event()

    async def blocked_build(
        _self: NodePool, _job: Callable[[], Frame]
    ) -> Frame:
        """模拟阻塞等待以验证总超时取消。Args: _self, _job。"""
        entered.set()
        await asyncio.Event().wait()
        raise AssertionError("组装等待应该被总预算取消")

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回空样本序列响应。Args: _request。"""
        return series_response([])

    monkeypatch.setattr(NodePool, "run", blocked_build)
    options = replace(connection(), load_timeout_s=0.01)
    async with BdmClient(
        options, transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="总时限"):
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )
    assert entered.is_set()


async def test_broken_assembly_pool_is_a_source_failure(
    monkeypatch: pytest.MonkeyPatch, frame_pool: NodePool
) -> None:
    """验证组装工作池中断会转化为数据源失败。Args: monkeypatch, frame_pool。"""

    async def fail_build(_self: NodePool, _job: Callable[[], Frame]) -> Frame:
        """模拟工作池异常退出。Args: _self, _job。"""
        raise BrokenProcessPool("worker exited")

    def respond(_request: httpx.Request) -> httpx.Response:
        """返回空样本序列响应。Args: _request。"""
        return series_response([])

    monkeypatch.setattr(NodePool, "run", fail_build)
    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="组装进程"):
            await load_frame(
                client, config(identifiers=["p1"]), now=NOW, pool=frame_pool
            )
