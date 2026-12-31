"""提供集成测试层共用的归档写入与报脏记录夹具。"""

from collections.abc import AsyncIterator

import pytest
from conftest import AppContext
from unit.dataset_fakes import FakeSetSink

from integration.dataset_helpers import ArchiveWriter
from lib.utils.ids import uuid7
from platform_server.apps.dataset.services.dirty import DatasetDirtyLog
from platform_server.container import _build_history_database
from platform_server.settings import Settings


@pytest.fixture
async def archive(
    app_context: AppContext, settings: Settings
) -> AsyncIterator[ArchiveWriter]:
    """提供隔离的测试点位归档写入器并在结束后清理数据。

    Args: app_context, settings。
    """
    del app_context
    database = _build_history_database(settings)
    writer = ArchiveWriter(database=database, source_id=uuid7())
    yield writer
    await writer.clear()
    await database.dispose()


@pytest.fixture
def dirty() -> DatasetDirtyLog:
    """提供内存版报脏集合测试替身。"""
    return DatasetDirtyLog(sink=FakeSetSink())
