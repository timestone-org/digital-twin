"""采集计划内容摘要版本号的计算一致性与变更敏感性契约测试。"""

import uuid

from collectwire import PlanPoint, PlanSource
from platform_server.apps.collect.services.plan_service import plan_version

SOURCE_ID = uuid.UUID("0192f0c0-0000-7000-8000-0000000000e1")  # 测试数据源 ID


def build_source(*point_codes: str) -> PlanSource:
    """一个带若干点位的计划数据源。

    Args: point_codes。
    """
    return PlanSource(
        source_id=SOURCE_ID,
        code="line-1",
        protocol="opcua",
        endpoint="opc.tcp://10.0.0.9:4840",
        read_mode="subscribe",
        poll_interval_ms=1000,
        options={},
        points=[
            PlanPoint(
                point_code=code,
                address=f"ns=2;s={code}",
                sampling_interval_ms=1000,
                archive_enabled=True,
                deadband=0.0,
                archive_max_interval_ms=60_000,
            )
            for code in point_codes
        ],
    )


def test_the_same_plan_hashes_to_the_same_version() -> None:
    """验证相同采集计划生成的版本号一致。"""
    first = plan_version([build_source("outlet_temp")], {})
    second = plan_version([build_source("outlet_temp")], {})
    assert first == second


def test_a_sha256_digest_is_64_hex_characters() -> None:
    """验证版本号为 64 位十六进制摘要。"""
    assert len(plan_version([build_source("outlet_temp")], {})) == 64


def test_adding_a_point_changes_the_version() -> None:
    """验证新增点位会导致计划版本号变化。"""
    before = plan_version([build_source("outlet_temp")], {})
    after = plan_version([build_source("outlet_temp", "inlet_temp")], {})
    assert before != after


def test_removing_a_point_changes_the_version() -> None:
    """验证删除点位会导致计划版本号变化。"""
    before = plan_version([build_source("outlet_temp", "inlet_temp")], {})
    after = plan_version([build_source("outlet_temp")], {})
    assert before != after


def test_changing_an_address_changes_the_version() -> None:
    """验证修改点位地址会导致计划版本号变化。"""
    before = plan_version([build_source("outlet_temp")], {})
    source = build_source("outlet_temp")
    moved = source.points[0].model_copy(update={"address": "ns=3;s=other"})
    changed = source.model_copy(update={"points": (moved,)})
    assert plan_version([changed], {}) != before


def test_changing_the_expected_data_type_changes_the_version() -> None:
    """验证修改点位期望数据类型会导致计划版本号变化。"""
    before = plan_version([build_source("outlet_temp")], {})
    source = build_source("outlet_temp")
    changed_point = source.points[0].model_copy(update={"data_type": "float"})
    changed = source.model_copy(update={"points": (changed_point,)})
    assert plan_version([changed], {}) != before


def test_an_empty_plan_still_has_a_version() -> None:
    """验证空采集计划仍返回合法长度的版本号。"""
    assert len(plan_version([], {})) == 64


def test_a_param_override_changes_the_version() -> None:
    """验证修改运行参数覆写会导致计划版本号变化。"""
    before = plan_version([build_source("outlet_temp")], {})
    after = plan_version(
        [build_source("outlet_temp")], {"archive": {"enabled": False}}
    )
    assert before != after


def test_a_password_change_changes_the_version() -> None:
    """验证修改数据源口令会导致计划版本号变化。"""
    before = plan_version([build_source("outlet_temp")], {})
    changed = build_source("outlet_temp").model_copy(
        update={"password": "secret"}
    )
    assert plan_version([changed], {}) != before
