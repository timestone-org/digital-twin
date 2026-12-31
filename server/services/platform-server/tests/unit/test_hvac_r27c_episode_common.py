"""验证开关机事件查询与历史预测对比共享纯逻辑及游标归一化契约。"""

import uuid
from datetime import UTC, datetime, timedelta
from unittest.mock import AsyncMock

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from lib.errors import ValidationFailed
from lib.web import CursorParams, encode_cursor
from platform_server.apps.hvac import crud as hvac_crud
from platform_server.apps.hvac.crud import EpisodePage
from platform_server.apps.hvac.models import (
    AcShutdownBatch,
    AcShutdownEpisode,
    AcStartupBatch,
    AcStartupEpisode,
)
from platform_server.apps.hvac.schemas import MAX_FILTER_SERIALS
from platform_server.apps.hvac.services import _episode_common as common
from platform_server.apps.hvac.services import (
    ac_shutdown_prediction_query,
    ac_shutdown_query,
    ac_startup_prediction_query,
    ac_startup_query,
)
from platform_server.apps.hvac.services.ac_shutdown_rules import (
    SHUTDOWN_LOGIC_VERSION,
)
from platform_server.apps.hvac.shutdowns import SHUTDOWN_OUTCOME_USABLE
from platform_server.apps.hvac.startups import (
    BATCH_STATUS_READY,
    OUTCOME_USABLE,
    PREDICTION_SOURCE_BACKFILLED,
    PREDICTION_SOURCE_RECORDED,
)

ROOM_ID = uuid.UUID("01960000-0000-7000-8000-000000000101")  # 测试房间标识
BATCH_ID = uuid.UUID("01960000-0000-7000-8000-000000000102")  # 测试批次标识
MODEL_ID = uuid.UUID("01960000-0000-7000-8000-000000000103")  # 测试模型标识
VERSION_A = uuid.UUID("01960000-0000-7000-8000-000000000201")  # 测试模型版本甲
VERSION_B = uuid.UUID("01960000-0000-7000-8000-000000000202")  # 测试模型版本乙
BASE_TIME = datetime(2026, 8, 12, 0, 0, tzinfo=UTC)  # 基准测试时刻


def _prediction_episode(
    offset_minutes: int,
    *,
    running_set: list[str] | None = None,
    actual_minutes: int | None = 10,
    predicted_minutes: float | None = 12.0,
    prediction_source: str | None = PREDICTION_SOURCE_RECORDED,
    model_id: uuid.UUID | None = MODEL_ID,
    version_id: uuid.UUID | None = VERSION_A,
) -> common.PredictionEpisode:
    """构造测试用通用预测对比事件快照。

    Args: offset_minutes, running_set, actual_minutes, predicted_minutes,
        prediction_source, model_id, version_id。
    """
    return common.PredictionEpisode(
        started_at=BASE_TIME + timedelta(minutes=offset_minutes),
        running_set=running_set if running_set is not None else ["K01"],
        actual_minutes=actual_minutes,
        predicted_minutes=predicted_minutes,
        prediction_source=prediction_source,
        predicted_model_id=model_id,
        predicted_model_version_id=version_id,
    )


def _comparable_episode(
    offset_minutes: int,
    *,
    prediction_source: str = PREDICTION_SOURCE_RECORDED,
    model_id: uuid.UUID | None = MODEL_ID,
    version_id: uuid.UUID = VERSION_A,
) -> common.ComparableEpisode:
    """构造测试用标准化可对比事件样本。

    Args: offset_minutes, prediction_source, model_id, version_id。
    """
    return common.extract_comparable(
        [
            _prediction_episode(
                offset_minutes,
                prediction_source=prediction_source,
                model_id=model_id,
                version_id=version_id,
            )
        ]
    )[0]


def _batch_fields(*, logic_version: int = 1) -> dict[str, object]:
    """构造测试用批次公共字段映射。Args: logic_version。"""
    return {
        "id": BATCH_ID,
        "room_id": ROOM_ID,
        "status": BATCH_STATUS_READY,
        "is_current": True,
        "params_fingerprint": "fp",
        "logic_version": logic_version,
        "window_start": BASE_TIME,
        "window_end": BASE_TIME,
        "shard_total": 1,
        "episode_count": 2,
        "unmatched_exclusion_count": 0,
        "configuration_snapshot": None,
    }


def _startup_row(
    offset_minutes: int, duration_minutes: int
) -> AcStartupEpisode:
    """构造测试用开机事件行。Args: offset_minutes, duration_minutes。"""
    started = BASE_TIME + timedelta(minutes=offset_minutes)
    return AcStartupEpisode(
        id=uuid.uuid4(),
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        started_at=started,
        running_set=["K01"],
        complied_at=started + timedelta(minutes=duration_minutes),
        duration_minutes=duration_minutes,
        outcome=OUTCOME_USABLE,
        readings={},
        idle_minutes=20,
    )


def _shutdown_row(offset_minutes: int, loss_minutes: int) -> AcShutdownEpisode:
    """构造测试用关机事件行。Args: offset_minutes, loss_minutes。"""
    started = BASE_TIME + timedelta(minutes=offset_minutes)
    return AcShutdownEpisode(
        id=uuid.uuid4(),
        batch_id=BATCH_ID,
        room_id=ROOM_ID,
        started_at=started,
        running_set=["K01"],
        lost_at=started + timedelta(minutes=loss_minutes),
        loss_minutes=loss_minutes,
        hold_minutes=max(loss_minutes - 1, 0),
        outcome=SHUTDOWN_OUTCOME_USABLE,
        readings={},
    )


@pytest.mark.parametrize(
    "raw_ts",
    [
        "2026-08-12T00:00:00",
        "0001-01-01T00:00:00+08:00",
        "9999-12-31T23:59:59-08:00",
        "not-a-timestamp",
    ],
    ids=["naive", "min-year-overflow", "max-year-overflow", "malformed"],
)
def test_shutdown_cursor_anchor_rejects_naive_and_overflow_timestamps(
    raw_ts: str,
) -> None:
    """验证关机事件游标锚点拒绝无时区、非法与越界时间戳。Args: raw_ts。"""
    cursor = encode_cursor({"before": raw_ts})
    with pytest.raises(ValidationFailed, match="游标不可解析"):
        ac_shutdown_query._anchor_of(cursor)


def test_cursor_anchor_handles_none_missing_field_and_utc_normalization() -> (
    None
):
    """验证游标解析空值、缺失字段报错与非 UTC 偏移归一化行为。"""
    assert common.anchor_of(None) is None
    with pytest.raises(ValidationFailed, match="游标不可解析"):
        common.anchor_of(encode_cursor({"other": "2026-08-12T00:00:00Z"}))

    cursor = encode_cursor({"before": "2026-08-12T08:30:00+08:00"})
    expected = datetime(2026, 8, 12, 0, 30, tzinfo=UTC)
    shutdown_anchor = ac_shutdown_query._anchor_of(cursor)
    assert shutdown_anchor == expected
    assert ac_startup_query._anchor_of(cursor) == expected
    assert shutdown_anchor is not None
    assert shutdown_anchor.tzinfo is UTC


def test_parse_serials_rejected_and_episode_filter_query_contract() -> None:
    """验证序列号解析边界、错误详情结构与扩展筛选对象字段集合。"""
    query = common.EpisodeFilterQuery()
    assert not hasattr(query, "outcome")
    assert not hasattr(query, "running_set")

    error = common.rejected("running_set", "测试错误")
    assert error.details[0].field == "running_set"
    assert error.details[0].code == "invalid_filter"
    assert common.parse_serials(None) is None
    assert common.parse_serials(" K02 , K01,K02 ") == ("K01", "K02")

    with pytest.raises(ValidationFailed, match="运行组合不能为空"):
        common.parse_serials(" ,  , ")

    too_many = ",".join(
        f"K{number:02d}" for number in range(MAX_FILTER_SERIALS + 1)
    )
    with pytest.raises(ValidationFailed, match="超出上限"):
        common.parse_serials(too_many)


def test_parse_filters_and_next_cursor_roundtrip() -> None:
    """验证对比筛选、事件筛选解析及下一页游标编解码往返。"""
    assert common.parse_comparison_filters(None) == common.ComparisonFilters()

    parsed = common.parse_episode_filters(
        OUTCOME_USABLE,
        "K02,K01",
        valid_outcomes=(OUTCOME_USABLE,),
        invalid_outcome_message="结果取值不在目录内",
        extra=common.EpisodeFilterQuery(
            prediction_source=PREDICTION_SOURCE_RECORDED,
            model_version_id=VERSION_A,
            started_at_gte=BASE_TIME,
            started_at_lt=BASE_TIME + timedelta(hours=1),
            should_include_excluded=False,
            has_prediction=True,
        ),
    )
    assert parsed.running_set == ("K01", "K02")
    assert parsed.should_include_excluded is False
    assert parsed.has_prediction is True

    default_parsed = common.parse_episode_filters(
        None,
        None,
        valid_outcomes=(OUTCOME_USABLE,),
        invalid_outcome_message="结果取值不在目录内",
    )
    assert default_parsed.should_include_excluded is True
    assert default_parsed.has_prediction is None

    with pytest.raises(ValidationFailed, match="起始时间必须早于结束时间"):
        common.parse_comparison_filters(
            None,
            extra=common.EpisodeFilterQuery(
                started_at_gte=BASE_TIME + timedelta(minutes=5),
                started_at_lt=BASE_TIME,
            ),
        )

    assert common.encode_next_cursor(BASE_TIME, has_more=False) is None
    assert common.encode_next_cursor(None, has_more=True) is None
    token = common.encode_next_cursor(BASE_TIME, has_more=True)
    assert token is not None
    assert common.anchor_of(token) == BASE_TIME


def test_shared_prediction_filters_extract_and_accuracy_edges() -> None:
    """验证通用预测筛选、样本提取与零分钟/等待分项误差边界计算。"""
    rows = [
        _prediction_episode(
            0,
            running_set=["K01"],
            actual_minutes=0,
            predicted_minutes=1.5,
            prediction_source=PREDICTION_SOURCE_RECORDED,
            version_id=VERSION_A,
        ),
        _prediction_episode(
            15,
            running_set=["K01", "K02"],
            actual_minutes=10,
            predicted_minutes=8.0,
            prediction_source=PREDICTION_SOURCE_BACKFILLED,
            version_id=VERSION_B,
        ),
        _prediction_episode(30, actual_minutes=None, predicted_minutes=9.0),
        _prediction_episode(
            45,
            actual_minutes=12,
            predicted_minutes=None,
            prediction_source=None,
            version_id=None,
        ),
    ]

    assert (
        len(common.apply_non_source_filters(rows, common.ComparisonFilters()))
        == 4
    )
    combo_rows = common.apply_non_source_filters(
        rows, common.ComparisonFilters(running_set=("K01", "K02"))
    )
    version_rows = common.apply_non_source_filters(
        rows, common.ComparisonFilters(model_version_id=VERSION_B)
    )
    window_rows = common.apply_non_source_filters(
        rows,
        common.ComparisonFilters(
            started_at_gte=BASE_TIME + timedelta(minutes=15),
            started_at_lt=BASE_TIME + timedelta(minutes=30),
        ),
    )
    assert (len(combo_rows), len(version_rows)) == (1, 1)
    assert [item.started_at for item in window_rows] == [
        BASE_TIME + timedelta(minutes=15)
    ]
    assert len(common.apply_source_filter(rows, None)) == 4
    assert (
        len(common.apply_source_filter(rows, PREDICTION_SOURCE_BACKFILLED)) == 1
    )

    comparable = common.extract_comparable(rows)
    assert len(comparable) == 2

    zero_only = common.accuracy_block([comparable[0]])
    assert (zero_only.zero_count, zero_only.waiting_count) == (1, 0)
    assert zero_only.zero_mae == pytest.approx(1.5)
    assert zero_only.waiting_mae is None

    waiting_only = common.accuracy_block([comparable[1]])
    assert (waiting_only.zero_count, waiting_only.waiting_count) == (0, 1)
    assert waiting_only.zero_mae is None
    assert waiting_only.waiting_mae == pytest.approx(2.0)


async def test_build_version_refs_and_summary_truncation() -> None:
    """验证版本引用汇总排序、缺失标签回退及超上限对比点位截断行为。"""
    samples = [
        _comparable_episode(0, model_id=None, version_id=VERSION_A),
        _comparable_episode(
            1,
            prediction_source=PREDICTION_SOURCE_BACKFILLED,
            model_id=MODEL_ID,
            version_id=VERSION_A,
        ),
        _comparable_episode(
            2,
            prediction_source=PREDICTION_SOURCE_BACKFILLED,
            model_id=None,
            version_id=VERSION_B,
        ),
    ]

    async def load_labels(
        version_ids: list[uuid.UUID],
    ) -> dict[uuid.UUID, tuple[str, int]]:
        """返回部分已知版本的名称和版本号映射。Args: version_ids。"""
        assert set(version_ids) == {VERSION_A, VERSION_B}
        return {VERSION_A: ("开机模型", 3)}

    refs = await common.build_version_refs(samples, load_labels=load_labels)
    assert len(refs) == 2
    assert (
        refs[0].model_version_id,
        refs[0].model_id,
        refs[0].name,
        refs[0].version,
        refs[0].recorded_count,
        refs[0].backfilled_count,
    ) == (VERSION_A, MODEL_ID, "开机模型", 3, 1, 1)
    assert (refs[1].model_version_id, refs[1].model_id, refs[1].name) == (
        VERSION_B,
        None,
        None,
    )

    empty = common.empty_summary_parts(None)
    assert (empty.total_episodes, empty.is_points_truncated) == (0, False)

    many = [
        _comparable_episode(offset)
        for offset in range(common.MAX_COMPARISON_POINTS + 5)
    ]
    parts = common.assemble_summary_parts(
        total_episodes=len(many) + 2,
        predicted_selected=many,
        predicted_base=many,
        missing=2,
        versions=refs,
        latest_backfill=None,
    )
    assert parts.is_points_truncated is True
    assert len(parts.recent) == common.MAX_COMPARISON_POINTS
    assert parts.recent[0].started_at == BASE_TIME + timedelta(minutes=5)
    assert parts.total_episodes == common.MAX_COMPARISON_POINTS + 7


async def test_list_episodes_and_empty_prediction_summaries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """验证开关机事件分页使用 replace 传参及无批次时返回空预测摘要。

    Args: monkeypatch。
    """
    session = AsyncMock(spec=AsyncSession)
    monkeypatch.setattr(
        hvac_crud.room_crud, "get", AsyncMock(return_value=object())
    )

    startup_page_mock = AsyncMock(
        return_value=[_startup_row(10, 10), _startup_row(0, 8)]
    )
    shutdown_page_mock = AsyncMock(
        return_value=[_shutdown_row(10, 15), _shutdown_row(0, 12)]
    )
    patches = (
        (
            hvac_crud.ac_startup_batch_crud,
            "find_current",
            AsyncMock(return_value=AcStartupBatch(**_batch_fields())),
        ),
        (hvac_crud.ac_startup_episode_crud, "page_by_batch", startup_page_mock),
        (
            hvac_crud.ac_startup_exclusion_crud,
            "map_by_room",
            AsyncMock(return_value={}),
        ),
        (
            hvac_crud.ac_shutdown_batch_crud,
            "find_current",
            AsyncMock(
                return_value=AcShutdownBatch(
                    **_batch_fields(logic_version=SHUTDOWN_LOGIC_VERSION)
                )
            ),
        ),
        (
            hvac_crud.ac_shutdown_episode_crud,
            "page_by_batch",
            shutdown_page_mock,
        ),
        (
            hvac_crud.ac_shutdown_exclusion_crud,
            "map_by_room",
            AsyncMock(return_value={}),
        ),
    )
    for target, member, value in patches:
        monkeypatch.setattr(target, member, value)

    cursor_token = encode_cursor({"before": "2026-08-12T09:00:00+08:00"})
    filters = EpisodePage(
        limit=0,
        outcome=OUTCOME_USABLE,
        running_set=("K01",),
        should_include_excluded=False,
    )
    startup_page = await ac_startup_query.list_episodes(
        session,
        room_id=ROOM_ID,
        cursor=CursorParams(limit=1, after=cursor_token),
        filters=filters,
    )
    shutdown_page = await ac_shutdown_query.list_shutdown_episodes(
        session,
        room_id=ROOM_ID,
        cursor=CursorParams(limit=1, after=cursor_token),
        filters=filters,
    )
    assert startup_page.has_more is True
    assert startup_page.next is not None
    assert shutdown_page.has_more is True
    assert shutdown_page.next is not None
    assert common.anchor_of(startup_page.next) == BASE_TIME + timedelta(
        minutes=10
    )
    expected_before = datetime(2026, 8, 12, 1, 0, tzinfo=UTC)
    for page_mock in (startup_page_mock, shutdown_page_mock):
        window = page_mock.await_args.kwargs["window"]
        assert (
            window.limit,
            window.before,
            window.running_set,
            window.should_include_excluded,
        ) == (1, expected_before, ("K01",), False)

    for batch_crud in (
        hvac_crud.ac_startup_batch_crud,
        hvac_crud.ac_shutdown_batch_crud,
    ):
        monkeypatch.setattr(
            batch_crud, "find_current", AsyncMock(return_value=None)
        )
    for backfill_crud in (
        ac_startup_prediction_query.ac_startup_backfill_crud,
        ac_shutdown_prediction_query.ac_shutdown_backfill_crud,
    ):
        monkeypatch.setattr(
            backfill_crud, "latest_by_room", AsyncMock(return_value=None)
        )
    empty_startup = await ac_startup_prediction_query.get_prediction_summary(
        session, room_id=ROOM_ID, filters=common.ComparisonFilters()
    )
    empty_shutdown = (
        await ac_shutdown_prediction_query.get_shutdown_prediction_summary(
            session, room_id=ROOM_ID, filters=common.ComparisonFilters()
        )
    )
    assert (empty_startup.total_episodes, empty_shutdown.total_episodes) == (
        0,
        0,
    )
