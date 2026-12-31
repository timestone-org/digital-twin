"""验证工作面快照渲染与状态块注入的契约。"""

import json
from typing import Any

from ai_assistant.apps.chat.services.memory import state_block
from ai_assistant.apps.chat.services.memory.prompt import build_system_prompt
from ai_assistant.apps.chat.services.perception.surface_context import (
    MAX_CONTEXT_CHARS,
    MAX_NAMED,
    render,
)


def _shot(**extra: Any) -> dict[str, Any]:
    """构造测试用工作面快照。

    Args: extra。
    """
    body: dict[str, Any] = {"node_count": 2, "selected_id": None}
    body.update(extra)
    return body


def test_no_snapshot_renders_nothing() -> None:
    """验证缺失或空快照时返回空文本。"""
    assert render(None) == ""
    assert render({}) == ""


def test_the_selected_node_gets_a_sentence_of_its_own() -> None:
    """验证单选节点的名称、类型与位置信息会被单独突出说明。"""
    text = render(
        _shot(
            selected_id="n7",
            selected={
                "id": "n7",
                "module_type": "info-card",
                "label": "机组温度",
                "section": "parts",
                "folder": {"folder_id": "f1"},
            },
        )
    )

    assert "机组温度" in text
    assert "info-card" in text
    assert "n7" in text
    assert "section=parts" in text
    assert "folder_id=f1" in text


def test_a_multi_selection_names_every_one_of_them() -> None:
    """验证多选时会逐项列出所有选中节点的标识与名称。"""
    text = render(
        _shot(
            selected_ids=["n1", "n2", "n3"],
            selected=[
                {"id": "n1", "module_type": "info-card", "label": "进水温度"},
                {"id": "n2", "module_type": "info-card", "label": "出水温度"},
                {"id": "n3", "module_type": "gauge-card", "label": "负荷"},
            ],
        )
    )

    assert "选中了 3 个" in text
    for name in ("进水温度", "出水温度", "负荷"):
        assert name in text
    for node_id in ("n1", "n2", "n3"):
        assert f"`{node_id}`" in text
    assert "不要扩大到别的节点" in text


def test_the_old_single_object_shape_is_still_understood() -> None:
    """验证兼容旧版单对象形态的选中项快照。"""
    text = render(
        _shot(selected={"id": "n7", "type": "panel", "name": "1 号信息板"})
    )

    assert "1 号信息板" in text
    assert "n7" in text


def test_ids_without_briefs_still_get_named() -> None:
    """验证仅有选中项标识而无详情时仍会列出各标识。"""
    text = render(_shot(selected_ids=["n1", "n2"]))

    assert "选中了 2 个" in text
    assert "`n1`" in text
    assert "`n2`" in text


def test_a_huge_selection_says_it_was_cut() -> None:
    """验证选中项数量超限时明确提示已截断并限制点名数量。"""
    many = [{"id": f"n{index}", "label": f"卡片{index}"} for index in range(20)]
    text = render(_shot(selected=many))

    assert "选中了 20 个" in text
    assert "截断" in text
    assert f"还有 {20 - MAX_NAMED} 个" in text
    assert "卡片19" not in text.split("```json")[0]


def test_an_empty_selection_array_reads_as_nothing_selected() -> None:
    """验证空的选中项列表会被渲染为未选中状态。"""
    assert "没有选中" in render(_shot(selected=[], selected_ids=[]))


def test_a_selected_configuration_section_is_not_called_no_selection() -> None:
    """验证选中配置节时不会误报为未选中。"""
    text = render(_shot(selected=[], selected_ids=[], selected_section="roam"))

    assert "选中的是配置节 `roam`" in text
    assert "没有选中" not in text


def test_no_selection_is_said_out_loud() -> None:
    """验证未选中任何对象时会显式说明无选中项。"""
    assert "没有选中" in render(_shot())


def test_a_bare_selected_id_still_gets_named() -> None:
    """验证仅提供选中项标识时仍会在输出中体现该标识。"""
    assert "n7" in render(_shot(selected_id="n7"))


def test_an_oversized_snapshot_says_it_was_cut() -> None:
    """验证快照过大时会显式提示已省略部分字段并限制输出长度。"""
    text = render(_shot(nodes=[{"id": f"n{index}"} for index in range(9000)]))

    assert "部分字段已省略" in text
    assert len(text) < MAX_CONTEXT_CHARS * 2


def test_the_snapshot_rides_along_in_the_state_block() -> None:
    """验证工作面快照会被包含在状态块输出中。"""
    assert "n7" in state_block.render(_shot(selected_id="n7"), None)


def test_truncated_snapshot_keeps_valid_json_and_selected_identity() -> None:
    """验证截断后的快照仍保持合法结构并保留选中项标识与截断标记。"""
    text = render(
        _shot(
            nodes=[{"id": f"n{index}"} for index in range(9000)],
            selected_id="selected-7",
            _truncated=False,
        )
    )
    body = json.loads(text.split("```json\n", 1)[1].split("```", 1)[0])
    assert body["selected_id"] == "selected-7"
    assert body["_truncated"] is True


def test_the_snapshot_never_rides_along_in_the_system_prompt() -> None:
    """验证工作面快照不会混入常驻系统提示词。"""
    prompt = build_system_prompt("dashboard-editor", surface_label="大屏编辑器")

    assert "这一页此刻的样子" not in prompt
