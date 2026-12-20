"""验证报告项标题键名契约及标准化开关的文本化展示。"""

from platform_server.apps.modeling.operators import (
    Frame,
    FrameColumn,
    Provenance,
    registry,
)
from platform_server.apps.modeling.operators.reporting import ReportBlock
from platform_server.apps.modeling.operators.supervised_report import (
    SupervisedRun,
    supervised_blocks,
)
from unit.modeling_fakes import hints_of

MINUTE_MS = 60_000  # 每分钟毫秒数


def history() -> Frame:
    """构造两行历史观测帧。"""
    return Frame(
        columns=(FrameColumn(key="load", name="负荷", dtype="number"),),
        rows=((1.0,), (2.0,)),
        index=(0, 30 * MINUTE_MS),
        provenance=Provenance(table_codes=("load",)),
    )


def supervised_run(*, should_standardize: bool) -> SupervisedRun:
    """构造最小监督拟合记录。Args: should_standardize。"""
    return SupervisedRun(
        algorithm_name="随机森林",
        training_rows=80,
        feature_count=3,
        truth=(1.0, 2.0),
        predicted=(1.0, 2.5),
        is_classification=False,
        should_standardize=should_standardize,
        notices=(),
    )


def item_names(block: ReportBlock) -> list[object]:
    """提取报告块中各条目的名称。Args: block。"""
    return [item.get("name") for item in block.payload["items"]]


def test_supervised_items_carry_their_name() -> None:
    """验证监督报告块中的每一项均携带非空名称。"""
    for block in supervised_blocks(supervised_run(should_standardize=True)):
        names = item_names(block)
        assert names
        assert all(isinstance(name, str) and name for name in names)


def test_standardization_is_said_in_words_not_as_a_number() -> None:
    """验证标准化开关以文字说明而非数值条目展示。"""
    on, _ = supervised_blocks(supervised_run(should_standardize=True))
    off, _ = supervised_blocks(supervised_run(should_standardize=False))
    keys = [item.get("key") for item in on.payload["items"]]
    assert "scaling" not in keys
    assert any("已在训练集内标准化" in text for text in hints_of(on))
    assert any("未做标准化" in text for text in hints_of(off))


def test_time_shift_items_carry_their_name() -> None:
    """验证时间平移报告项携带预期中文名称。"""
    operator, _ = registry.build("time_shift", {"offset_minutes": 30})
    operator.run({"frame": history()})
    (block,) = operator.report()
    assert item_names(block) == ["历史观测向后平移"]
