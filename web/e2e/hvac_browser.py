"""在可回滚的真实 PostgreSQL 与平台 API 上执行 HVAC 的 Playwright 验收。"""

import asyncio
import os
import socket
import uuid
from collections.abc import Mapping
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import pytest
import uvicorn
from conftest import AppContext, SignHeaders
from fastapi import FastAPI, Request, Response
from integration.ac_model_helpers import _mark_trained, create_model, seed_room
from integration.hvac_workflow_helpers import (
    seed_training_episodes,
    workflow_graph,
)
from integration.modeling_helpers import create_pipeline
from integration.workflow_training_driver import train_selected_workflow
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource, InMemoryStream

from lib.stream import StreamGroup
from platform_server.apps.hvac.services.ac_workflow_training import (
    WorkflowTrainer,
)

WEB = Path(__file__).resolve().parents[1]  # 前端工程根目录


def _minute_samples() -> list[dict[str, object]]:
    """构造用于回放验收的分钟级采样数据。"""
    now = datetime.now(ZoneInfo("Asia/Shanghai")).replace(
        tzinfo=None, second=0, microsecond=0
    )

    def row(
        at: datetime, running: bool, temperature: float
    ) -> dict[str, object]:
        """生成单条分钟级采样记录。

        Args: at, running, temperature。
        """
        return {
            "CT": at,
            "fan_frequency": 42.0 if running else 0.0,
            "workshop_temp_avg": temperature,
            "workshop_humidity_avg": 50.0,
            "fresh_air_temp": 28.0,
            "fresh_air_humidity": 65.0,
            "chilled_water_supply_temp": 7.0,
        }

    rows = []
    for days in (3, 2, 1):
        start = now - timedelta(days=days)
        rows.extend(
            row(start + timedelta(minutes=i), i == 0, 27.0 if i == 5 else 23.0)
            for i in range(6)
        )
    rows.append(row(now - timedelta(minutes=3), True, 23.0))
    rows.append(row(now, True, 23.0))
    return rows


class WindowedAcSource(FakeAcSource):
    """按半开时间窗返回回放可见的分钟级采样数据。"""

    async def fetch_all(
        self, sql: str, params: Mapping[str, object]
    ) -> list[dict[str, object]]:
        """按查询时间窗返回采样记录。

        Args: sql, params。
        """
        start = params.get("anchor")
        stop = params.get("range_end")
        if not isinstance(start, datetime) or not isinstance(stop, datetime):
            return await super().fetch_all(sql, params)
        limit = params.get("row_limit")
        assert isinstance(limit, int)
        return [
            row
            for row in self.samples
            if isinstance(at := row["CT"], datetime) and start <= at < stop
        ][:limit]


@pytest.fixture
def ac_source() -> FakeAcSource:
    """提供带时间窗过滤的空调采样数据源夹具。"""
    return WindowedAcSource(samples=_minute_samples())


def _model_routes(model: str) -> set[tuple[str, str]]:
    """返回指定模型允许代理的路由集合。

    Args: model。
    """
    return {
        ("GET", f"ac-models/{model}"),
        ("GET", f"ac-models/{model}/predictions"),
        ("GET", f"ac-models/{model}/workflow-bindings"),
        ("GET", f"ac-models/{model}/workflow-candidates"),
        ("GET", f"ac-models/{model}/publication"),
        ("PUT", f"ac-models/{model}/publication"),
        ("DELETE", f"ac-models/{model}/publication"),
        ("POST", f"ac-models/{model}/publication:publish"),
        ("POST", f"ac-models/{model}:predict-shutdown-loss"),
        ("POST", f"ac-models/{model}:recommend"),
    }


def _bridge(context: AppContext, model: str, rooms: tuple[str, str]) -> FastAPI:
    """构建将浏览器请求转发至隔离平台应用的服务。

    Args: context, model, rooms。
    """
    app = FastAPI()
    prefix = "/api/v1/platform/"
    allowed = _model_routes(model) | {
        ("GET", "rooms"),
        ("GET", "ac-units"),
        ("GET", "modeling-pipelines"),
        ("GET", "ac-models"),
        ("POST", "ac-models"),
    }
    for room in rooms:
        allowed.update(
            {
                ("GET", f"rooms/{room}/live-readings"),
                ("GET", f"rooms/{room}/startup-batches"),
            }
        )
    lock = asyncio.Lock()

    @app.api_route(
        prefix + "{path:path}", methods=["GET", "POST", "PUT", "DELETE"]
    )
    async def forward(path: str, request: Request) -> Response:
        """校验并转发受允许的平台接口请求。

        Args: path, request。
        """
        modeling_read = request.method == "GET" and path.split("/", maxsplit=1)[
            0
        ] in {
            "modeling-runs",
            "modeling-model-versions",
            "modeling-operators",
        }
        if (request.method, path) not in allowed and not modeling_read:
            return Response(status_code=404)
        headers = {"content-type": "application/json"}
        if key := request.headers.get("Idempotency-Key"):
            headers["Idempotency-Key"] = key
        async with lock:
            result = await context.client.request(
                request.method,
                prefix + path,
                params=request.query_params,
                content=await request.body(),
                headers=headers,
            )
            if (
                path == "ac-models"
                and request.method == "POST"
                and result.is_success
            ):
                if result.json()["data"].get("training_pipeline_id"):
                    target = StreamGroup(
                        stream="browser:run", group="test", consumer="test"
                    )
                    await train_selected_workflow(
                        context,
                        uuid.UUID(result.json()["data"]["id"]),
                        WorkflowTrainer(
                            context.sessions, InMemoryStream(), target
                        ),
                    )
                allowed.update(
                    _model_routes(str(uuid.UUID(result.json()["data"]["id"])))
                )
        return Response(
            result.content, result.status_code, media_type="application/json"
        )

    return app


@pytest.mark.asyncio
async def test_hvac_browser(
    app_context: AppContext,
    sign: SignHeaders,
    ac_source: FakeAcSource,
    node_writer: FakeNodeWriter,
) -> None:
    """验证 HVAC 预测全流程的浏览器交互与点位下发结果。

    Args: app_context, sign, ac_source, node_writer。
    """
    room = await seed_room(app_context.session)
    shutdown_room = await seed_room(
        app_context.session, has_startup_batch=False
    )
    await seed_training_episodes(app_context.session, room)
    pipeline = await create_pipeline(
        app_context.client,
        "room-browser-" + uuid.uuid4().hex[:8],
        workflow_graph(room.room_id, None, "hvac_startup"),
    )
    model = await create_model(app_context.client, sign(), room)
    await _mark_trained(
        app_context.session,
        uuid.UUID(model["id"]),
        running_set=list(room.serials),
    )
    instance_id, node_id = uuid.uuid4(), uuid.uuid4()
    node_writer.add(instance_id, node_id, data_type="double")
    recent = ac_source.samples[-1]["CT"]
    assert isinstance(recent, datetime)
    replay = recent.replace(tzinfo=ZoneInfo("Asia/Shanghai")) - timedelta(
        minutes=2
    )
    app = _bridge(
        app_context,
        model["id"],
        (str(room.room_id), str(shutdown_room.room_id)),
    )
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen()
        server = uvicorn.Server(
            uvicorn.Config(app, log_level="error", lifespan="off")
        )
        task = asyncio.create_task(server.serve(sockets=[listener]))
        try:
            process = await asyncio.create_subprocess_exec(
                "pnpm",
                "exec",
                "playwright",
                "test",
                "--config",
                "e2e/hvac.config.ts",
                cwd=WEB,
                env={
                    **os.environ,
                    "HVAC_BROWSER_TRAIN_PIPELINE": pipeline["name"],
                    "HVAC_BROWSER_MODEL_ID": model["id"],
                    "HVAC_BROWSER_STARTUP_ROOM": str(room.room_id),
                    "HVAC_BROWSER_SHUTDOWN_ROOM": str(shutdown_room.room_id),
                    "HVAC_BROWSER_REPLAY": replay.isoformat(),
                    "HVAC_BROWSER_OPCUA_INSTANCE": str(instance_id),
                    "HVAC_BROWSER_OPCUA_NODE": str(node_id),
                    "HVAC_BROWSER_BACKEND": f"http://127.0.0.1:{listener.getsockname()[1]}",
                },
            )
            assert await process.wait() == 0
            assert len(node_writer.writes) == 3
            assert all(
                target == instance_id
                and len(items) == 1
                and items[0].id == node_id
                for target, items in node_writer.writes
            )
        finally:
            server.should_exit = True
            await task
