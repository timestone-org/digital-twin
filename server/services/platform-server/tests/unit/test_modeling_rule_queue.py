"""规则任务队列目标隔离测试。"""

from lib.stream import StreamGroup
from platform_server.apps.modeling.services.run_queue import rules_target


def test_rule_target_preserves_consumer_and_isolates_stream_and_group() -> None:
    """验证规则目标保留消费者并隔离流名与消费组。"""
    trained = StreamGroup(
        stream="platform:modeling:run", group="modeling-runners", consumer="api"
    )
    rule = rules_target(trained)
    assert rule.stream == "platform:modeling:run:rules"
    assert rule.group == "modeling-runners:rules"
    assert rule.consumer == trained.consumer
    assert trained.stream == "platform:modeling:run"
    assert trained.group == "modeling-runners"
