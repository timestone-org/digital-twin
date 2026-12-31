"""验证数据集保留期清理语句与安全约束契约。"""

import re

from platform_server.apps.dataset.crud import retention as retention_crud
from platform_server.container import TIMESCALE_SCHEMA

DELETE_TEXT = str(retention_crud.DELETE_SQL)  # 清理删除语句文本
CHUNKS_TEXT = str(retention_crud.CHUNKS_SQL)  # 分块查询语句文本


def test_the_delete_predicate_has_no_subquery_at_all() -> None:
    """验证删除语句不含子查询或关联条件。"""
    assert "SELECT" not in DELETE_TEXT.upper()
    assert "JOIN" not in DELETE_TEXT.upper()
    assert "(" not in DELETE_TEXT


def test_the_delete_predicate_carries_both_ts_bounds() -> None:
    """验证删除语句同时限定时间上下界。"""
    assert re.search(r"ts\s*>=\s*:from_ts", DELETE_TEXT) is not None
    assert re.search(r"ts\s*<\s*:to_ts", DELETE_TEXT) is not None


def test_the_delete_is_pinned_to_one_table_by_a_bound_parameter() -> None:
    """验证删除语句通过绑定参数限定表与时间范围。"""
    assert ":table_id" in DELETE_TEXT
    assert set(retention_crud.DELETE_SQL._bindparams) == {
        "table_id",
        "from_ts",
        "to_ts",
    }


def test_both_statements_name_the_table_fully_qualified() -> None:
    """验证两条清理语句均使用全限定表名。"""
    assert retention_crud.RECORDS_TABLE == "platform.dataset_records"
    prefix = f"DELETE FROM {retention_crud.RECORDS_TABLE}"  # noqa: S608  # 常量
    assert prefix in DELETE_TEXT
    assert f"'{retention_crud.RECORDS_TABLE}'" in CHUNKS_TEXT


def test_show_chunks_is_reached_through_the_timescale_schema() -> None:
    """验证分块查询函数显式限定时序扩展模式名。"""
    assert retention_crud.TIMESCALE_SCHEMA == TIMESCALE_SCHEMA
    assert f"{TIMESCALE_SCHEMA}.show_chunks(" in CHUNKS_TEXT


def test_the_chunk_listing_is_bounded_on_both_sides_too() -> None:
    """验证分块查询语句同时限定起止时间边界。"""
    assert ":older_than" in CHUNKS_TEXT
    assert ":newer_than" in CHUNKS_TEXT


def test_the_chunk_name_whitelist_rejects_what_could_be_injected() -> None:
    """验证分块名白名单拒绝非法或注入特征输入。"""
    assert retention_crud.CHUNK_NAME.match("_timescaledb_internal._hyper_5_2")
    assert retention_crud.CHUNK_NAME.match('"weird$name"')
    assert not retention_crud.CHUNK_NAME.match("chunk; DROP TABLE x")
    assert not retention_crud.CHUNK_NAME.match("chunk name")
    assert not retention_crud.CHUNK_NAME.match("chunk--")


def test_the_reindex_waits_for_the_lock_only_briefly() -> None:
    """验证索引重建的锁等待超时配置为短时上限。"""
    assert retention_crud.REINDEX_LOCK_TIMEOUT.endswith("s")
    assert int(retention_crud.REINDEX_LOCK_TIMEOUT.removesuffix("s")) <= 10
