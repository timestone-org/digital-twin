"""从部署点位映射启动 local16 的额外开机组合发布器。"""

import argparse
import asyncio
import json
import signal
import tempfile
import time
from dataclasses import asdict
from pathlib import Path

from lib.config import load_settings_or_exit
from lib.logging import configure_logging, get_logger
from platform_server.apps.hvac.schemas.ac_observed_publication import (
    ObservedReceipt,
    ObservedRoom,
    load_observed_rooms,
)
from platform_server.apps.hvac.services.ac_observed_publication import (
    ObservedPublisher,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.container import build_container
from platform_server.settings import Settings

STATUS_FILENAME = "hvac-observed-status.json"  # 发布状态回执文件名
_INTERVAL_S = 60  # 轮询发布周期秒数
_ROOM_BUDGET_S = 55  # 单房间发布超时秒数
_logger = get_logger("platform.hvac.observed")


def _status_record(receipt: ObservedReceipt) -> dict[str, object]:
    """将单房间发布回执转换为状态记录字典。

    Args: receipt。
    """
    record = asdict(receipt)
    if record.pop("is_paused"):
        record["paused"] = True
    return record


def _save_status(receipts: list[ObservedReceipt]) -> None:
    """将各房间发布回执持久化为状态文件。

    Args: receipts。
    """
    directory = Path(tempfile.gettempdir())
    with tempfile.TemporaryDirectory(dir=directory) as work:
        pending = Path(work) / STATUS_FILENAME
        pending.write_text(
            json.dumps(
                {
                    "time": time.time(),
                    "rooms": [_status_record(receipt) for receipt in receipts],
                },
                ensure_ascii=False,
            ),
            encoding="utf-8",
        )
        pending.replace(directory / STATUS_FILENAME)


async def cycle(
    publisher: ObservedPublisher,
    rooms: tuple[ObservedRoom, ...],
    stop: asyncio.Event,
) -> None:
    """执行一轮房间组合发布并在全部完成后保存回执。

    Args: publisher, rooms, stop。
    """
    receipts: list[ObservedReceipt] = []
    for room in rooms:
        if stop.is_set():
            return
        try:
            async with asyncio.timeout(_ROOM_BUDGET_S):
                receipt = await publisher.publish_room(room)
        except Exception as error:
            _logger.warning(
                "hvac_observed_write_failed",
                "额外组合下发失败",
                room_id=str(room.room),
                error=error,
            )
        else:
            receipts.append(receipt)
            _logger.info(
                "hvac_observed_published",
                "额外组合下发完成",
                room_id=str(room.room),
                written=receipt.written,
                predicted=receipt.predicted,
                reason=receipt.error,
            )
    if len(receipts) == len(rooms) and not stop.is_set():
        await asyncio.to_thread(_save_status, receipts)


async def serve(settings: Settings, rooms: tuple[ObservedRoom, ...]) -> None:
    """按配置持续发布额外开机组合直至收到停止信号。

    Args: settings, rooms。
    """
    container = build_container(settings)
    reader = AcSourceReader(
        source=container.ac_source,
        timezone=settings.acsource_timezone,
        live_lookback_minutes=settings.acsource_live_lookback_minutes,
    )
    publisher = ObservedPublisher(
        container.database,
        reader,
        container.nodes,
        WorkflowInference(
            container.model_inference, container.object_store, reader
        ),
    )
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        loop.add_signal_handler(sig, stop.set)
    try:
        while not stop.is_set():
            await cycle(publisher, rooms, stop)
            try:
                await asyncio.wait_for(stop.wait(), timeout=_INTERVAL_S)
            except TimeoutError:
                continue
    finally:
        await container.model_inference.close()
        await container.ac_source.dispose()
        await container.database.dispose()


def main() -> None:
    """解析命令行参数并启动额外开机组合发布循环。"""
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("config", type=Path)
    args = parser.parse_args()
    rooms = load_observed_rooms(args.config)
    settings = load_settings_or_exit(Settings)
    configure_logging(
        service=settings.app_name,
        role="observed-publisher",
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    asyncio.run(serve(settings, rooms))


if __name__ == "__main__":
    main()
