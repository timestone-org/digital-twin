"""能管取数按标识输出完整列以及按对齐后单元格保护计算资源。"""

import json
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from platform_server.apps.modeling.services import bdm_frame
from platform_server.apps.modeling.services.bdm_client import (
    BdmClient,
    BdmReadFailed,
)
from platform_server.apps.modeling.services.bdm_frame import load_frame
from platform_server.apps.modeling.services.run_pool import NodePool
from unit.test_modeling_bdm import NOW, config, connection, success


@pytest.fixture
def frame_pool() -> Iterator[NodePool]:
    """提供测试用数据帧组装执行池并在结束时关闭。"""
    pool = NodePool(factory=lambda: ThreadPoolExecutor(max_workers=1))
    try:
        yield pool
    finally:
        pool.shutdown()


@pytest.mark.parametrize(
    ("kind", "id_field", "result_field", "count"),
    [
        ("point", "pointIds", "pointId", 16),
        ("raw", "propertyIds", "propertyId", 16),
        ("formula", "codes", "code", 9),
    ],
)
async def test_reads_every_selected_identifier_as_an_output_column(
    frame_pool: NodePool,
    kind: str,
    id_field: str,
    result_field: str,
    count: int,
) -> None:
    """验证所有选中标识均作为独立列输出。

    Args: frame_pool, kind, id_field, result_field, count。
    """
    identifiers = [f"id-{index}" for index in range(count)]
    requests: list[str] = []

    def respond(request: httpx.Request) -> httpx.Response:
        """校验单标识请求并返回递增样本值。Args: request。"""
        selected = json.loads(request.content)[id_field]
        assert len(selected) == 1
        requests.append(selected[0])
        series = {
            result_field: selected[0],
            "samples": [{"ct": "2026-10-25 00:00:00", "value": len(requests)}],
        }
        return success({"kind": kind, "series": [series]})

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        frame = await load_frame(
            client,
            config(kind=kind, identifiers=identifiers),
            now=NOW,
            pool=frame_pool,
        )
    assert requests == identifiers
    assert frame.keys == tuple(identifiers)
    assert frame.rows == (tuple(range(1, count + 1)),)


async def test_frame_cell_budget_includes_missing_values_after_alignment(
    frame_pool: NodePool, monkeypatch: pytest.MonkeyPatch
) -> None:
    """验证单元格上限计入对齐产生的缺失占位。Args: frame_pool, monkeypatch。"""
    monkeypatch.setattr(bdm_frame, "MAX_FRAME_CELLS", 3)

    def respond(request: httpx.Request) -> httpx.Response:
        """按标识返回错位时间戳的样本。Args: request。"""
        identifier = json.loads(request.content)["pointIds"][0]
        hour = "00" if identifier == "p1" else "01"
        return success(
            {
                "series": [
                    {
                        "pointId": identifier,
                        "samples": [
                            {"ct": f"2026-10-25 {hour}:00:00", "value": 1}
                        ],
                    }
                ]
            }
        )

    async with BdmClient(
        connection(), transport=httpx.MockTransport(respond)
    ) as client:
        with pytest.raises(BdmReadFailed, match="超过单元格上限"):
            await load_frame(client, config(), now=NOW, pool=frame_pool)
        frame = await load_frame(
            client, config(row_limit=1), now=NOW, pool=frame_pool
        )
    assert frame.keys == ("p1", "p2")
    assert frame.rows == ((None, 1.0),)
    assert frame.provenance.is_truncated
