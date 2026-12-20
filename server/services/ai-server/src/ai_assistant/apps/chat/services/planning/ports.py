"""定义聊天规划编排层的策略阈值配置契约（ADR-0024）。"""

from dataclasses import dataclass


@dataclass(frozen=True)
class PlanPolicy:
    """定义执行计划的数量、长度及自动续跑阈值配置。"""

    max_items: int = 30  # 单份计划最大条目数
    max_item_title_chars: int = 200  # 条目标题最大字符数
    max_note_chars: int = 500  # 条目备注最大字符数
    max_auto_continues: int = 3  # 计划未完结时的最大自动续跑次数
