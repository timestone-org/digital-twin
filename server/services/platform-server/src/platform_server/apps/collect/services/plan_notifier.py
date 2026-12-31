"""提供采集计划变更通知的广播能力。"""

from dataclasses import dataclass
from typing import Protocol

from collectwire import TRACEPARENT_KEY
from lib.logging import current_traceparent, get_logger

_logger = get_logger("platform.collect.plan")

EVENT_KIND = "plan_changed"  # 计划变更事件类型


class ChannelPublisher(Protocol):
    """频道消息发布协议。"""

    async def publish(self, channel: str, payload: dict[str, object]) -> int:
        """向指定频道发布消息并返回订阅者数。Args: channel, payload。"""
        ...


@dataclass(frozen=True)
class PlanNotifier:
    """采集计划变更广播器。"""

    publisher: ChannelPublisher
    channel: str

    async def notify(self, *, reason: str) -> None:
        """广播采集计划变更事件。Args: reason。"""
        payload: dict[str, object] = {
            "kind": EVENT_KIND,
            "reason": reason,
            TRACEPARENT_KEY: current_traceparent(),
        }
        try:
            await self.publisher.publish(self.channel, payload)
        except Exception as error:
            _logger.warning(
                "plan_notify_failed",
                "计划变更通知未发出，collector 将按周期重拉兜底",
                reason=reason,
                error_type=type(error).__name__,
            )
            return
        _logger.info("plan_notified", "已广播计划变更", reason=reason)
