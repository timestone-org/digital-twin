"""验证大屏运行参数覆盖在发布循环中的生效行为。"""

import httpx
import pytest
from unit.database_fakes import MakerSessions

from platform_server.publish_knobs import PublishKnobs, read_knobs
from platform_server.settings import API_PREFIX, Settings

pytestmark = pytest.mark.requires_postgres

# 大屏参数分组地址。
DASHBOARD_SECTION_URL = f"{API_PREFIX}/runtime-params/dashboard"


async def test_without_overrides_the_loop_runs_on_env_values(
    worker_sessions: MakerSessions, settings: Settings
) -> None:
    """验证无覆盖记录时发布循环使用环境变量默认值。

    Args: worker_sessions, settings。
    """
    knobs = await read_knobs(worker_sessions, settings)
    assert knobs == PublishKnobs(
        window_s=settings.publish_window_ms / 1000,
        reconcile_interval_s=settings.publish_reconcile_interval_s,
        max_items=settings.publish_max_items,
    )


async def test_a_saved_override_is_what_the_loop_reads(
    app_client: httpx.AsyncClient,
    worker_sessions: MakerSessions,
    settings: Settings,
) -> None:
    """验证保存的运行参数覆盖会被发布循环读取。

    Args: app_client, worker_sessions, settings。
    """
    written = await app_client.put(
        DASHBOARD_SECTION_URL,
        json={
            "values": {
                "publish_window_ms": 500,
                "publish_max_items": 10,
                "publish_reconcile_interval_s": 7,
            }
        },
    )
    assert written.status_code == 200, written.text
    knobs = await read_knobs(worker_sessions, settings)
    assert knobs == PublishKnobs(
        window_s=0.5, reconcile_interval_s=7.0, max_items=10
    )
