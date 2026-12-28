"""整装应用测试用假容器，以进程内假件替代跨进程长生命周期依赖。"""

import json
from dataclasses import dataclass, field, replace

import httpx

from lib.idempotency import IdempotencyStore
from lib.testing import InMemoryCache
from platform_server.apps.collect.services import CommandBus, PlanNotifier
from platform_server.apps.dashboard.services import StaticPointCatalog
from platform_server.apps.dataset.services import (
    BackfillJobs,
    DatasetDirtyLog,
    DatasetLatestCache,
)
from platform_server.container import IDEMPOTENCY_NAMESPACE, Container
from platform_server.realtime import RealtimeClient
from unit.collect_fakes import (
    FakeChannelPublisher,
    FakeCommandTransport,
    FakeHistorySource,
)
from unit.database_fakes import MakerSessions
from unit.dataset_fakes import (
    FakeSetSink,
    RecordingRecomputeRunner,
    RecordingRunner,
    recompute_jobs,
)
from unit.opcua_fakes import FakeNodeWriter
from unit.source_fakes import FakeAcSource

BROWSE_TIMEOUT_S = 10.0  # 浏览命令超时秒数
COMMAND_TIMEOUT_S = 5.0  # 单条命令超时秒数
SUBTREE_TIMEOUT_S = 15.0  # 子树命令超时秒数
PLAN_CHANNEL = "collect:plan:changed"  # 采集计划变更频道


@dataclass(frozen=True)
class CollectFakes:
    """采集面那三跳跨进程调用的假件，一次性交给用例。"""

    bus: FakeCommandTransport
    plans: FakeChannelPublisher
    history: FakeHistorySource
    topics: list[dict[str, object]] = field(
        default_factory=list[dict[str, object]]
    )


@dataclass(frozen=True)
class ExternalFakes:
    """整装应用需要替换的全部跨进程依赖集合。"""

    ac_source: FakeAcSource
    points: StaticPointCatalog
    collect: CollectFakes
    nodes: FakeNodeWriter
    dirty: FakeSetSink


def faked_container(
    built: Container, fakes: ExternalFakes, sessions: MakerSessions
) -> Container:
    """构建以进程内假件替代外部依赖的应用容器。

    Args: built, fakes, sessions。
    """
    latest_cache = DatasetLatestCache(store=InMemoryCache())
    dirty = DatasetDirtyLog(sink=fakes.dirty, invalidator=latest_cache)
    jobs_store = InMemoryCache()
    return replace(
        built,
        realtime=RealtimeClient(
            base_url=built.settings.realtime_base_url,
            service_key=built.settings.edge_service_key.get_secret_value(),
            timeout_s=built.settings.realtime_timeout_s,
            transport=_topic_transport(fakes.collect),
        ),
        dataset=replace(
            built.dataset,
            dirty=dirty,
            latest_cache=latest_cache,
            backfill=RecordingRunner(
                sessions=sessions,
                history=fakes.collect.history,
                dirty=dirty,
                jobs=BackfillJobs(store=jobs_store),
                settings=built.settings,
            ),
            recompute=RecordingRecomputeRunner(
                sessions=sessions,
                dirty=dirty,
                jobs=recompute_jobs(jobs_store),
                timezone=built.dataset.timezone,
                instance=built.settings.app_instance,
            ),
        ),
        nodes=fakes.nodes,
        idempotency=IdempotencyStore(
            cache=InMemoryCache(), namespace=IDEMPOTENCY_NAMESPACE
        ),
        command_bus=CommandBus(
            transport=fakes.collect.bus,
            browse_timeout_s=BROWSE_TIMEOUT_S,
            command_timeout_s=COMMAND_TIMEOUT_S,
            subtree_timeout_s=SUBTREE_TIMEOUT_S,
        ),
        plan_notifier=PlanNotifier(
            publisher=fakes.collect.plans, channel=PLAN_CHANNEL
        ),
        history=fakes.collect.history,
    )


def _topic_transport(fakes: CollectFakes) -> httpx.MockTransport:
    """拦住 app 对主题登记接口的请求。Args: fakes。"""

    def reply(request: httpx.Request) -> httpx.Response:
        """校验并记录实时主题登记请求。Args: request。"""
        if (
            request.method != "POST"
            or request.url.path != "/internal/v1/realtime/topics"
        ):
            raise AssertionError("整装应用用例发出了未预期的实时调用")
        message: dict[str, object] = json.loads(request.content)
        fakes.topics.append(message)
        return httpx.Response(204)

    return httpx.MockTransport(reply)


def recording_recompute(container: Container) -> RecordingRecomputeRunner:
    """取出装配进去的重算替身。

    Args: container。
    """
    runner = container.dataset.recompute
    assert isinstance(runner, RecordingRecomputeRunner)
    return runner
