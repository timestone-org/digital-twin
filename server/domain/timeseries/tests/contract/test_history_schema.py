"""锁住宽表列契约：常量与 docs/COLLECT_DESIGN.md §6 的建表 DDL 逐字一致。

列名在这里改了而迁移或查询没跟上，只会读出空结果，不会报错。
"""

from datetime import timedelta

from timeseries.quality import QUALITIES
from timeseries.schema import (
    CHUNK_INTERVAL,
    HISTORY_COLUMNS,
    HISTORY_SCHEMA,
    HISTORY_TABLE,
    PRIMARY_KEY_COLUMNS,
    SEGMENT_BY,
    TIME_COLUMN,
)

DDL_QUALIFIED_TABLE = "collect.point_history"  # 完整表名
DDL_COLUMNS = (  # 表列名清单
    "source_id",
    "point_code",
    "ts",
    "value_num",
    "value_text",
    "quality",
)
DDL_PRIMARY_KEY = "PRIMARY KEY (source_id, point_code, ts)"  # 主键约束
DDL_QUALITY_CHECK = "quality IN ('good','uncertain','bad')"  # 质量等级约束
DDL_HYPERTABLE_TIME_COLUMN = "ts"  # 分区时间列
DDL_CHUNK_TIME_INTERVAL = "interval '6 hours'"  # 分块时间间隔
DDL_COMPRESS_SEGMENTBY = "source_id, point_code"  # 压缩分段键


def test_the_table_lives_in_the_collect_schema() -> None:
    """验证表名包含所属模式名且与建表定义一致。"""
    assert f"{HISTORY_SCHEMA}.{HISTORY_TABLE}" == DDL_QUALIFIED_TABLE


def test_the_column_tuple_matches_the_ddl_in_order() -> None:
    """验证表列顺序与建表定义完全一致。"""
    assert HISTORY_COLUMNS == DDL_COLUMNS


def test_the_primary_key_is_the_natural_composite_key() -> None:
    """验证主键由数据源、点位编码和时间戳按序组成。"""
    assert f"PRIMARY KEY ({', '.join(PRIMARY_KEY_COLUMNS)})" == DDL_PRIMARY_KEY


def test_every_key_column_is_a_column_of_the_table() -> None:
    """验证主键列均属于表列定义。"""
    assert set(PRIMARY_KEY_COLUMNS) <= set(HISTORY_COLUMNS)


def test_the_partition_column_is_the_timestamp() -> None:
    """验证分区时间列与建表定义一致且位于表列中。"""
    assert TIME_COLUMN == DDL_HYPERTABLE_TIME_COLUMN
    assert TIME_COLUMN in HISTORY_COLUMNS


def test_chunks_span_six_hours() -> None:
    """验证分块时间间隔为六小时。"""
    hours = CHUNK_INTERVAL // timedelta(hours=1)
    assert f"interval '{hours} hours'" == DDL_CHUNK_TIME_INTERVAL


def test_the_segment_key_keeps_point_code() -> None:
    """验证压缩分段键包含点位编码并与建表定义一致。"""
    assert ", ".join(SEGMENT_BY) == DDL_COMPRESS_SEGMENTBY


def test_the_segment_key_columns_belong_to_the_table() -> None:
    """验证压缩分段键列均属于表列定义。"""
    assert set(SEGMENT_BY) <= set(HISTORY_COLUMNS)


def test_the_quality_grades_match_the_check_constraint() -> None:
    """验证质量等级集合与建表检查约束一致。"""
    values = ",".join(f"'{grade}'" for grade in QUALITIES)
    assert f"quality IN ({values})" == DDL_QUALITY_CHECK
