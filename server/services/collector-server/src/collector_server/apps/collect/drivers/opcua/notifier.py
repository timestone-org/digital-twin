"""提供 OPC UA 订阅通知路由与采样转发能力。"""

from collections.abc import Sequence

from asyncua import Node, ua
from asyncua.common.subscription import DataChangeNotif

from collector_server.apps.collect.drivers.base import (
    DriverNotConnected,
    Sample,
    ValueSink,
)
from collector_server.apps.collect.drivers.opcua import mapping
from collector_server.apps.collect.drivers.opcua.recovery import (
    BadQualityMonitor,
)
from collector_server.clock import Clock


class DataChangeNotifier:
    """接收并转发单个会话的订阅值变化通知。"""

    def __init__(self, *, sink: ValueSink, clock: Clock) -> None:
        """初始化通知转发器。

        Args: sink, clock。
        """
        self._sink = sink
        self._clock = clock
        self._codes: dict[str, dict[str, None]] = {}
        self._node_ids: dict[str, str] = {}
        self._versions: dict[str, int] = {}
        self._next_version = 0
        self._provisional: dict[str, Sample | None] = {}
        self._failed_status: ua.StatusCode | None = None
        self.bad_quality = BadQualityMonitor()

    def status_change_notification(
        self, status: ua.StatusChangeNotification
    ) -> None:
        """记录订阅状态异常供健康检查处理。

        Args: status。
        """
        if status.Status.is_bad():
            self._failed_status = status.Status

    def check_subscription(self) -> None:
        """校验当前订阅是否处于可用状态。"""
        if self._failed_status is not None:
            raise DriverNotConnected(
                f"OPC UA 订阅已失效：{self._failed_status.name}"
            )

    def track(self, node_id: str, point_code: str) -> None:
        """登记节点与点位编码的映射关系。

        Args: node_id, point_code。
        """
        self.forget(point_code)
        self._codes.setdefault(node_id, {})[point_code] = None
        self._node_ids[point_code] = node_id
        self._advance(point_code)

    def stage(self, node_id: str, point_code: str) -> None:
        """预登记待确认订阅点位并暂存早到通知。

        Args: node_id, point_code。
        """
        self.track(node_id, point_code)
        self._provisional[point_code] = None

    def confirm(self, point_codes: Sequence[str]) -> None:
        """确认订阅成功并释放暂存的首值。

        Args: point_codes。
        """
        for code in point_codes:
            sample = self._provisional.pop(code, None)
            if sample is not None:
                self._emit(code, sample)

    def forget(self, point_code: str) -> None:
        """移除点位的订阅路由与暂存状态。

        Args: point_code。
        """
        node_id = self._node_ids.pop(point_code, None)
        self._versions.pop(point_code, None)
        self._provisional.pop(point_code, None)
        self.bad_quality.forget(point_code)
        if node_id is None:
            return
        tracked = self._codes[node_id]
        del tracked[point_code]
        if not tracked:
            del self._codes[node_id]

    def prepare_initial(self, point_codes: Sequence[str]) -> dict[str, int]:
        """获取有效点位当前的版本快照。

        Args: point_codes。
        """
        return {
            code: self._versions[code]
            for code in point_codes
            if code in self._versions
        }

    def feed_initial(
        self, point_code: str, sample: Sample, *, version: int
    ) -> None:
        """在版本未变更时写入补读初值。

        Args: point_code, sample, version。
        """
        if self._versions.get(point_code) == version:
            self._emit(point_code, sample)

    def _advance(self, point_code: str) -> None:
        """递增指定点位的状态版本号。

        Args: point_code。
        """
        self._next_version += 1
        self._versions[point_code] = self._next_version

    def _emit(self, point_code: str, sample: Sample) -> None:
        """暂存或向下游转发一条采样记录。

        Args: point_code, sample。
        """
        self._advance(point_code)
        if point_code in self._provisional:
            self._provisional[point_code] = sample
            return
        self.bad_quality.observe(point_code, sample[2])
        self._sink(point_code, *sample)

    def datachange_notification(
        self, node: Node, value: object, data: DataChangeNotif
    ) -> None:
        """同步处理单次数据变化通知并转发采样。

        Args: node, value, data。
        """
        point_codes = self._codes.get(node.nodeid.to_string())
        if not point_codes:
            return
        reading = data.monitored_item.Value
        sample: Sample = (
            value,
            mapping.timestamp_ms_of(reading, fallback_ms=self._clock()),
            mapping.quality_of(reading.StatusCode),
        )
        for point_code in point_codes:
            self._emit(point_code, sample)
