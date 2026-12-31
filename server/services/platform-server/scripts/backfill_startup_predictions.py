"""一次性批量补全历史开机事件预测时间（使用各房间当前生效开机模型）。"""

import argparse
import asyncio
import json
import sys
import uuid
from dataclasses import dataclass

from lib.config import load_settings_or_exit
from lib.errors import AppError
from lib.logging import configure_logging
from platform_server.apps.hvac.crud import ac_startup_batch_crud
from platform_server.apps.hvac.services.ac_room_model_timeline import (
    seed_missing_room_histories,
)
from platform_server.apps.hvac.services.ac_source_reader import AcSourceReader
from platform_server.apps.hvac.services.ac_startup_prediction_backfill import (
    enqueue_backfill,
    run_backfill_job,
)
from platform_server.apps.hvac.services.ac_workflow import WorkflowInference
from platform_server.container import Container, build_container
from platform_server.settings import Settings


@dataclass(frozen=True)
class _CliArgs:
    room_id: uuid.UUID | None
    should_recompute_backfilled: bool


def _parse_args() -> _CliArgs:
    parser = argparse.ArgumentParser(
        description="用当前生效开机模型批量补全历史开机事件预测时长"
    )
    parser.add_argument(
        "--room-id",
        type=uuid.UUID,
        default=None,
        help="仅补全指定房间 UUID；省略时遍历全部存在当前批次的房间",
    )
    parser.add_argument(
        "--recompute-backfilled",
        action="store_true",
        help="用当前模型重算已有 backfilled 记录（绝不覆盖 recorded）",
    )
    parsed = parser.parse_args()
    return _CliArgs(
        room_id=parsed.room_id,
        should_recompute_backfilled=bool(parsed.recompute_backfilled),
    )


async def _target_rooms(
    container: Container, requested: uuid.UUID | None
) -> list[uuid.UUID]:
    if requested is not None:
        return [requested]
    async with container.database.session() as session:
        return await ac_startup_batch_crud.rooms_with_current(session)


async def _run_room(
    container: Container,
    reader: AcSourceReader,
    inference: WorkflowInference,
    *,
    room_id: uuid.UUID,
    should_recompute_backfilled: bool,
) -> dict[str, object]:
    try:
        async with container.database.session() as session:
            job = await enqueue_backfill(
                session,
                room_id=room_id,
                should_recompute_backfilled=should_recompute_backfilled,
                requested_by="cli:backfill",
                timezone=reader.timezone,
            )
    except AppError as error:
        return {
            "room_id": str(room_id),
            "status": "skipped",
            "reason": error.message,
        }
    finished = await run_backfill_job(
        container.database, reader, inference, job.id
    )
    if finished is None:
        return {"room_id": str(room_id), "status": "missing"}
    return {
        "room_id": str(room_id),
        "job_id": str(finished.id),
        "status": finished.status,
        "total": finished.total_count,
        "predicted": finished.predicted_count,
        "unavailable": finished.unavailable_count,
        "skipped": finished.skipped_count,
        "error": finished.error,
    }


async def _run_all(args: _CliArgs) -> int:
    settings = load_settings_or_exit(Settings)
    configure_logging(
        service=settings.app_name,
        role="backfill-cli",
        instance=settings.app_instance,
        level=settings.app_log_level,
        log_format=settings.app_log_format,
    )
    container = build_container(settings)
    reader = AcSourceReader(
        source=container.ac_source, timezone=settings.acsource_timezone
    )
    inference = WorkflowInference(
        container.model_inference, container.object_store, reader
    )
    try:
        seeded = await seed_missing_room_histories(
            container.database, reader.timezone
        )
        rooms = await _target_rooms(container, args.room_id)
        results = [
            await _run_room(
                container,
                reader,
                inference,
                room_id=room_id,
                should_recompute_backfilled=args.should_recompute_backfilled,
            )
            for room_id in rooms
        ]
        summary = {"seeded_histories": seeded, "rooms": results}
        sys.stdout.write(
            f"{json.dumps(summary, ensure_ascii=False, indent=2)}\n"
        )
        failed = any(item.get("status") == "failed" for item in results)
        return 1 if failed else 0
    finally:
        await container.model_inference.close()
        await container.ac_source.dispose()
        await container.database.dispose()


def main() -> None:  # pragma: no cover - CLI 入口
    raise SystemExit(asyncio.run(_run_all(_parse_args())))


if __name__ == "__main__":  # pragma: no cover - CLI 脚本入口
    main()
