"""点位搜索压缩保留可寻址身份、降级说明和明确的省略数量。"""

import json

from knowledge_server.apps.chat.services.search_receipt import (
    compact_search_receipts,
)

SOURCE = "00000000-0000-4000-8000-000000000001"  # 示例采集源标识


def receipt(count: int = 6, note: str | None = None) -> str:
    """构造模拟点位搜索回执 JSON。Args: count, note。"""
    return json.dumps(
        {
            "items": [
                {
                    "node_key": f"{SOURCE}:temperature{index}",
                    "name": f"水箱{index}温度",
                    "source_id": "00000000-0000-4000-8000-000000000001",
                    "source_name": "采集源",
                    "source_protocol": "modbus_tcp",
                    "is_enabled": False,
                }
                for index in range(count)
            ],
            "mode": "keyword",
            "pending_count": 6,
            "note": note,
        },
        ensure_ascii=False,
    )


def test_other_tools_and_errors_are_unchanged() -> None:
    """验证非点位搜索回执与错误文本保持原样。"""
    texts = [
        '{"kind":"collect.live.v1","node_key":"source:point"}',
        "失败：没有权限",
        "{'picked':['one']}",
    ]
    assert compact_search_receipts(texts) == texts


def test_sources_are_deduplicated_and_disabled_state_is_preserved() -> None:
    """验证采集源去重并保留禁用状态与协议信息。"""
    result = json.loads(compact_search_receipts([receipt()])[0])
    assert len(result["sources"]) == 1
    assert result["sources"][0]["is_enabled"] is False
    assert result["sources"][0]["protocol"] == "modbus_tcp"
    assert result["items"][0]["node_key"].endswith(":temperature0")


def test_mixed_source_protocols_remain_distinguishable() -> None:
    """验证不同协议的采集源在压缩后仍可区分。"""
    parsed = json.loads(receipt(1))
    second = dict(parsed["items"][0])
    second["source_id"] = "00000000-0000-4000-8000-000000000002"
    second["node_key"] = f"{second['source_id']}:temperature1"
    second["source_name"] = "PLC二号线"
    second["source_protocol"] = "opcua"
    parsed["items"].append(second)
    result = json.loads(compact_search_receipts([json.dumps(parsed)])[0])
    assert {one["protocol"] for one in result["sources"]} == {
        "modbus_tcp",
        "opcua",
    }


def test_multiple_searches_share_the_total_budget() -> None:
    """验证多条搜索回执共享总预算并显式标注省略数量。"""
    results = compact_search_receipts([receipt(), receipt()])
    assert sum(map(len, results)) <= 700
    for raw in results:
        result = json.loads(raw)
        assert result["omitted_count"] > 0
        assert "省略" in result["note"]


def test_embedding_degradation_is_not_hidden() -> None:
    """验证语义检索降级说明与待索引数量不会被吞没。"""
    result = json.loads(
        compact_search_receipts([receipt(0, "语义检索不可用")])[0]
    )
    assert result["note"] == "语义检索不可用"
    assert result["mode"] == "keyword"
    assert result["pending_count"] == 6
    assert result["items"] == []


def test_large_parallel_batches_receive_explicit_guidance() -> None:
    """验证大批量并行搜索结果附带收敛查询提示。"""
    results = compact_search_receipts([receipt()] * 10)
    assert all("一次只查询" in result for result in results)
    assert sum(map(len, results)) <= 700


def test_oversized_notes_are_not_silently_returned_as_empty_matches() -> None:
    """验证过长说明不会被静默压缩为空匹配结果。"""
    result = compact_search_receipts([receipt(0, "说明" * 1000)])[0]
    assert "回执过大" in result


def test_wide_budget_preserves_units_descriptions_and_parallel_candidates() -> (
    None
):
    """验证充足预算下保留单位、截断描述与并行候选条目。"""
    payload = json.loads(receipt(3, "有 20930 个点位正在等待语义索引"))
    for index, item in enumerate(payload["items"]):
        item["unit"] = "℃"
        item["description"] = f"第{index}台冷却塔出水温度设定" + "详" * 80
    raw = json.dumps(payload, ensure_ascii=False)
    results = compact_search_receipts([raw, raw], max_chars=2400)
    assert sum(map(len, results)) <= 2400
    for text_item in results:
        parsed = json.loads(text_item)
        assert parsed["omitted_count"] == 0
        assert len(parsed["items"]) == 3
        assert parsed["items"][0]["unit"] == "℃"
        assert len(parsed["items"][0]["description"]) == 60
        assert "user.ask" in parsed["note"]


def test_wide_budget_drops_descriptions_before_omitting_candidates() -> None:
    """验证预算受限时先舍弃描述以尽量保留候选条目。"""
    payload = json.loads(receipt(5))
    for item in payload["items"]:
        item["description"] = "描述" * 30
    raw = json.dumps(payload, ensure_ascii=False)
    rendered = compact_search_receipts([raw], max_chars=820)[0]
    parsed = json.loads(rendered)
    assert parsed["omitted_count"] == 0
    assert "description" not in parsed["items"][0]


def test_omission_note_separates_from_existing_note_cleanly() -> None:
    """验证省略提示与原有说明之间使用合适标点分隔。"""
    raw_plain = receipt(6, "仍有待索引点位")
    raw_punct = receipt(6, "仍有待索引点位。")
    plain_note = json.loads(compact_search_receipts([raw_plain, raw_plain])[0])[
        "note"
    ]
    punct_note = json.loads(compact_search_receipts([raw_punct, raw_punct])[0])[
        "note"
    ]
    assert "仍有待索引点位；省略" in plain_note
    assert "仍有待索引点位。省略" in punct_note


def test_wide_budget_empty_point_search_guides_kb_fallback() -> None:
    """验证宽预算下无匹配点位时会引导改查知识库报告、手册与报警方案。"""
    parsed = json.loads(
        compact_search_receipts([receipt(0)], max_chars=2400)[0]
    )
    assert parsed["items"] == []
    assert "kb.list_bases" in parsed["note"]
    assert "kb.search" in parsed["note"]
    assert "报警记录解决方案" in parsed["note"]


def test_wide_budget_multi_candidates_warn_against_unrelated_points() -> None:
    """验证宽预算多候选回执提醒无关候选改查知识库。"""
    parsed = json.loads(
        compact_search_receipts([receipt(3)], max_chars=2400)[0]
    )
    assert "kb.list_bases" in parsed["note"]
    assert "user.ask" in parsed["note"]
