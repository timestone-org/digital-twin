"""台账历史回填端点集成测试。

验证回填启动、进度查询、取消、幂等键与权限控制契约。
"""

import uuid
from datetime import timedelta

import httpx
import pytest
from conftest import AppContext, SignHeaders
from unit.dataset_fakes import HalfBrokenStore

from integration.backfill_helpers import (
    aggregate_table,
    backfill_url,
    bucket_ago,
    current_bucket,
)
from integration.dataset_helpers import (
    HTTP_CONFLICT,
    HTTP_NOT_FOUND,
    HTTP_OK,
    code_of,
    create_column,
    data_of,
)
from lib.utils.timeutils import format_rfc3339
from platform_server.apps.dataset.catalog import (
    DATASET_BACKFILL,
    DATASET_VIEW,
)
from platform_server.apps.dataset.services import BackfillJobs
from platform_server.apps.dataset.services.backfill_jobs import KEY_PREFIX

pytestmark = pytest.mark.requires_postgres

HTTP_ACCEPTED = 202  # 已受理状态码
HTTP_BAD_REQUEST = 400  # 请求无效状态码
HTTP_FORBIDDEN = 403  # 权限不足状态码
HTTP_UNAVAILABLE = 503  # 服务不可用状态码
INVALID_RANGE_CODE = 41230  # 回填区间无效错误码


def a_range(*, first: int, last: int) -> dict[str, str]:
    """构造从更早桶到较近桶的回填区间载荷。

    Args: first（起始偏移桶数）, last（结束偏移桶数）。
    """
    return {
        "since": format_rfc3339(bucket_ago(first)),
        "until": format_rfc3339(bucket_ago(last)),
    }


async def a_table_with_a_point(context: AppContext) -> str:
    """创建绑定点位的按小时聚合台账并返回其标识。

    Args: context。
    """
    table = await aggregate_table(context.client)
    await create_column(
        context.client,
        str(table["id"]),
        key="均温",
        name="均温",
        source="point",
        node_key=f"{uuid.uuid4()}:meter_kwh",
        agg="avg",
    )
    return str(table["id"])


async def test_starting_a_backfill_answers_with_the_whole_job(
    app_context: AppContext,
) -> None:
    """验证启动回填返回完整任务状态与说明。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)

    response = await app_context.client.post(
        backfill_url(table_id), json=a_range(first=8, last=6)
    )

    assert response.status_code == HTTP_ACCEPTED, response.text
    job = data_of(response)
    assert job["status"] == "running"
    assert job["total_buckets"] == 3
    assert job["done_buckets"] == 0
    assert job["fast_path"] == "raw"
    assert any("原始表" in note for note in job["notes"])
    await app_context.backfill.drain(timeout_s=30)


async def test_the_requested_range_is_echoed_next_to_the_clamped_one(
    app_context: AppContext,
) -> None:
    """验证回填回执同时返回请求区间与裁剪后区间。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)
    until = format_rfc3339(current_bucket() + timedelta(hours=1))

    response = await app_context.client.post(
        backfill_url(table_id),
        json={"since": format_rfc3339(bucket_ago(8)), "until": until},
    )

    job = data_of(response)
    assert job["requested_until"] == until
    assert job["until"] < until
    assert job["is_clamped"] is True
    assert any("向前采集器" in note for note in job["notes"])
    await app_context.backfill.drain(timeout_s=30)


async def test_a_range_with_no_backfillable_bucket_is_a_bad_request(
    app_context: AppContext,
) -> None:
    """验证无可回填桶的区间会被拒绝。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)

    response = await app_context.client.post(
        backfill_url(table_id), json=a_range(first=0, last=0)
    )

    assert response.status_code == HTTP_BAD_REQUEST
    assert code_of(response) == INVALID_RANGE_CODE


async def test_a_second_backfill_on_a_busy_table_is_refused(
    app_context: AppContext,
) -> None:
    """验证同一台账已有回填任务时会拒绝并发启动。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)
    await app_context.backfill.jobs.claim(uuid.UUID(table_id), "someone-else")

    response = await app_context.client.post(
        backfill_url(table_id), json=a_range(first=8, last=6)
    )

    assert response.status_code == HTTP_CONFLICT


async def test_the_same_idempotency_key_does_not_start_a_second_job(
    app_context: AppContext,
) -> None:
    """验证相同幂等键重试不会启动第二个回填任务。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)
    body = a_range(first=8, last=6)
    headers = {"Idempotency-Key": "backfill-once"}

    first = await app_context.client.post(
        backfill_url(table_id), json=body, headers=headers
    )
    second = await app_context.client.post(
        backfill_url(table_id), json=body, headers=headers
    )

    assert (first.status_code, second.status_code) == (
        HTTP_ACCEPTED,
        HTTP_ACCEPTED,
    )
    assert data_of(second)["started_at"] == data_of(first)["started_at"]
    await app_context.backfill.drain(timeout_s=30)


async def test_a_table_with_no_job_answers_null_rather_than_404(
    app_context: AppContext,
) -> None:
    """验证从未回填的台账查询进度返回空值。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)

    response = await app_context.client.get(backfill_url(table_id))

    assert response.status_code == HTTP_OK
    assert data_of(response) is None


async def test_the_progress_endpoint_gives_back_the_whole_job(
    app_context: AppContext,
) -> None:
    """验证进度查询端点返回与启动响应一致的任务信息。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)
    started = await app_context.client.post(
        backfill_url(table_id), json=a_range(first=8, last=6)
    )

    response = await app_context.client.get(backfill_url(table_id))

    assert data_of(response) == data_of(started)


async def test_cancelling_when_nothing_runs_is_a_404(
    app_context: AppContext,
) -> None:
    """验证无运行中任务时取消请求返回未找到。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)

    response = await app_context.client.delete(backfill_url(table_id))

    assert response.status_code == HTTP_NOT_FOUND


async def test_cancelling_a_running_job_raises_the_flag_the_worker_reads(
    app_context: AppContext,
) -> None:
    """验证取消运行中任务会记录取消标记。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)
    await app_context.client.post(
        backfill_url(table_id), json=a_range(first=8, last=6)
    )
    await app_context.backfill.drain(timeout_s=30)
    await _mark_running_again(app_context, table_id)

    response = await app_context.client.delete(backfill_url(table_id))

    assert response.status_code == HTTP_OK
    assert await app_context.backfill.jobs.is_cancelled(uuid.UUID(table_id))


async def _mark_running_again(context: AppContext, table_id: str) -> None:
    """将最近一次回填任务状态置回运行中。

    Args: context, table_id。
    """
    jobs = context.backfill.jobs
    found = await jobs.read(uuid.UUID(table_id))
    assert found is not None
    found["status"] = "running"
    await jobs.store.set_json(
        f"{KEY_PREFIX}{table_id}", found, ttl_s=jobs.state_ttl_s
    )


async def test_reading_progress_needs_only_the_view_code(
    app_client: httpx.AsyncClient, app_context: AppContext, sign: SignHeaders
) -> None:
    """验证仅持有查看权限即可查询回填进度。

    Args: app_client, app_context, sign。
    """
    table_id = await a_table_with_a_point(app_context)

    response = await app_client.get(
        backfill_url(table_id), headers=sign([DATASET_VIEW])
    )

    assert response.status_code == HTTP_OK


async def test_the_view_code_alone_cannot_start_a_backfill(
    app_client: httpx.AsyncClient, app_context: AppContext, sign: SignHeaders
) -> None:
    """验证仅持有查看权限不能启动回填。Args: app_client, app_context, sign。"""
    table_id = await a_table_with_a_point(app_context)

    response = await app_client.post(
        backfill_url(table_id),
        json=a_range(first=8, last=6),
        headers=sign([DATASET_VIEW]),
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_the_backfill_code_alone_cannot_read_the_table_list(
    app_client: httpx.AsyncClient, sign: SignHeaders
) -> None:
    """验证仅持有回填权限不能读取台账列表。Args: app_client, sign。"""
    response = await app_client.get(
        "/api/v1/platform/dataset-tables", headers=sign([DATASET_BACKFILL])
    )

    assert response.status_code == HTTP_FORBIDDEN


async def test_a_start_that_cannot_record_its_progress_frees_the_lock(
    app_context: AppContext,
) -> None:
    """验证启动阶段记录进度失败会释放占用以便重试。Args: app_context。"""
    table_id = await a_table_with_a_point(app_context)
    app_context.backfill.jobs = BackfillJobs(store=HalfBrokenStore())

    response = await app_context.client.post(
        backfill_url(table_id), json=a_range(first=8, last=6)
    )

    assert response.status_code == HTTP_UNAVAILABLE
    assert await app_context.backfill.jobs.claim(uuid.UUID(table_id), "next")
