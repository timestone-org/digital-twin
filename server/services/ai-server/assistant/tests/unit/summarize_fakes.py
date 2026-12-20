"""提供上下文摘要折叠测试用的记录型假对象。"""

from ai_assistant.apps.chat.models import ChatMessage
from llmcore.memory import Summary


class RecordingSummarizer:
    """按脚本作答，并记下拿到的上一段摘要。"""

    def __init__(self, answer: Summary | None) -> None:
        """初始化记录型摘要器及其预设返回值。

        Args: answer。
        """
        self.answer = answer
        self.calls = 0
        self.previous: Summary | None = None

    async def fold(
        self,
        dropped: list[ChatMessage],
        through_seq: int,
        previous: Summary | None,
    ) -> Summary | None:
        """记一次，回脚本里那一段。

        Args: dropped, through_seq, previous。
        """
        self.calls += 1
        self.previous = previous
        return self.answer


class RecordingSession:
    """只认 `execute` 的假库会话，记下写过几条。"""

    def __init__(self) -> None:
        """初始化已执行语句记录列表。"""
        self.written: list[object] = []

    async def execute(self, statement: object) -> None:
        """记下这条语句。

        Args: statement。
        """
        self.written.append(statement)
