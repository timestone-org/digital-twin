"""数据集目录元数据与数据源对象名白名单校验测试。"""

import pytest

from platform_server.apps.hvac.datasets import (
    DATASET_RAW_MINUTE,
    dataset_keys,
    find_dataset,
    limitable_metric_keys,
    metric_keys,
)
from platform_server.apps.hvac.errors import SourceObjectInvalid
from platform_server.apps.hvac.services.ac_data_service import (
    ensure_valid_source_object,
)


def test_the_raw_minute_dataset_lists_all_nineteen_source_columns() -> None:
    """验证原始分钟数据集包含全部 19 个无重复的源指标列且边界列正确。"""
    dataset = find_dataset(DATASET_RAW_MINUTE)
    assert dataset is not None
    keys = metric_keys(dataset)
    assert len(keys) == 19
    assert keys[0] == "workshop_temp_avg"
    assert keys[-1] == "fan_frequency"
    assert len(set(keys)) == 19


def test_an_unknown_dataset_key_resolves_to_none() -> None:
    """验证未知数据集键解析为空且目录仅注册预期数据集。"""
    assert find_dataset("hourly_energy") is None
    assert dataset_keys() == frozenset({DATASET_RAW_MINUTE})


def test_only_the_two_workshop_metrics_accept_limits() -> None:
    """验证仅两项车间温湿度指标支持配置上下限。"""
    assert limitable_metric_keys() == frozenset(
        {"workshop_temp_avg", "workshop_humidity_avg"}
    )


@pytest.mark.parametrize(
    "name",
    [
        "KTStartData_K01",
        "LegacyData",
        "a",
        "A1_2",
        "K" * 128,
    ],
)
def test_a_plain_identifier_is_accepted(name: str) -> None:
    """验证合法裸标识符对象名被原样接受。

    Args: name。
    """
    assert ensure_valid_source_object(name) == name


@pytest.mark.parametrize(
    "name",
    [
        "",
        "K" * 129,
        "KT-01",
        "KT 01",
        "KT;DROP TABLE x",
        "KT'01",
        "[KT01]",
        "dbo.KT01",
        "KTStartData_K01\n",
        "\nKTStartData_K01",
        "中文视图",
    ],
)
def test_anything_that_is_not_a_bare_identifier_is_rejected(name: str) -> None:
    """验证非裸标识符对象名均被拒绝。

    Args: name。
    """
    with pytest.raises(SourceObjectInvalid):
        ensure_valid_source_object(name)
