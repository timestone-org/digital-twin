"""验证平台服务与实时枢纽之间的路径、载荷、鉴权头与主题域契约。"""

import re
from pathlib import Path

from platform_server.apps.collect.services.point_frames import (
    KEY_ERROR,
    KEY_QUALITY,
    KEY_TIMESTAMP_MS,
    KEY_VALUE,
    POINT_STATES,
)
from platform_server.apps.collect.services.topics import (
    PUBLISHER_NAME as COLLECT_PUBLISHER,
)
from platform_server.apps.collect.services.topics import (
    TOPIC_PREFIX as COLLECT_PREFIX,
)
from platform_server.apps.collect.services.topics import (
    TOPIC_REQUIRED_CODE as COLLECT_CODE,
)
from platform_server.apps.dashboard.services.topics import (
    PUBLISHER_NAME,
    TOPIC_PREFIX,
    TOPIC_REQUIRED_CODE,
    TOPIC_SEPARATOR,
)
from platform_server.apps.dataset.services.topics import (
    PUBLISHER_NAME as DATASET_PUBLISHER,
)
from platform_server.apps.dataset.services.topics import (
    TOPIC_PREFIX as DATASET_PREFIX,
)
from platform_server.apps.dataset.services.topics import (
    TOPIC_REQUIRED_CODE as DATASET_CODE,
)
from platform_server.realtime import (
    PUBLISH_BATCH_PATH,
    PUBLISH_PATH,
    TOPICS_PATH,
)

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
# 实时枢纽源码目录
HUB = ROOT / "server" / "services" / "realtime-hub" / "src" / "realtime_hub"
# 实时枢纽内部接口文件
INTERNAL_API = HUB / "apps" / "channel" / "api" / "internal.py"
# 实时枢纽主题契约文件
TOPIC_SCHEMAS = HUB / "apps" / "channel" / "schemas" / "topic.py"
HUB_DEPS = HUB / "apps" / "channel" / "deps.py"  # 枢纽鉴权依赖文件
HUB_SETTINGS = HUB / "settings.py"  # 枢纽配置文件
DATASOURCE_CONTRACT = (  # 前端数据源契约文件
    ROOT / "web" / "packages" / "contracts" / "src" / "datasource.ts"
)
_UNION = re.compile(  # 前端联合数组匹配正则
    r"export const (?P<name>\w+) = \[(?P<body>[^\]]*)\] as const", re.DOTALL
)
_MEMBER = re.compile(r"'([^']+)'")  # 数组字面量成员匹配正则


def hub_text(path: Path) -> str:
    """读取实时枢纽指定源码文件内容。Args: path。"""
    return path.read_text(encoding="utf-8")


def test_the_topics_path_is_the_one_the_hub_serves() -> None:
    """验证主题登记路径与实时枢纽服务口径一致。"""
    prefix = 'prefix=f"{INTERNAL_PREFIX}/realtime"'
    assert prefix in hub_text(INTERNAL_API)
    assert 'INTERNAL_PREFIX = "/internal/v1"' in hub_text(HUB_SETTINGS)
    assert TOPICS_PATH == "/internal/v1/realtime/topics"


def test_the_publish_path_is_the_one_the_hub_serves() -> None:
    """验证消息发布与批量发布路径与实时枢纽服务口径一致。"""
    assert '@router.post("/publish"' in hub_text(INTERNAL_API)
    assert '@router.post("/publish:batch"' in hub_text(INTERNAL_API)
    assert PUBLISH_PATH == "/internal/v1/realtime/publish"
    assert PUBLISH_BATCH_PATH == "/internal/v1/realtime/publish:batch"


def test_the_declare_payload_matches_the_hub_input_model() -> None:
    """验证主题登记载荷字段与枢纽入参契约一致。"""
    declared = hub_text(TOPIC_SCHEMAS)
    for field in ("topic:", "required_code:", "publisher:"):
        assert field in declared


def test_the_publish_payload_matches_the_hub_input_model() -> None:
    """验证消息发布载荷结构与枢纽入参契约一致。"""
    published = hub_text(TOPIC_SCHEMAS)
    assert "class PublishIn" in published
    assert "items: list[dict[str, Any]]" in published


def test_the_service_key_header_is_the_one_the_hub_compares() -> None:
    """验证服务密钥请求头与实时枢纽校验口径一致。"""
    assert "x_service_key" in hub_text(HUB_DEPS)


def test_the_hub_does_not_know_the_dashboard_topic_namespace() -> None:
    """验证实时枢纽不依赖大屏主题命名空间。"""
    namespace = f"{TOPIC_PREFIX}{TOPIC_SEPARATOR}"
    assert all(
        namespace not in hub_text(path) for path in sorted(HUB.rglob("*.py"))
    )


def test_the_item_states_match_the_frontend_union() -> None:
    """验证点位状态集合与前端数据源契约一致。"""
    text = DATASOURCE_CONTRACT.read_text(encoding="utf-8")
    unions = {
        match.group("name"): frozenset(_MEMBER.findall(match.group("body")))
        for match in _UNION.finditer(text)
    }
    assert set(POINT_STATES) == unions["POINT_STATES"]


def test_the_item_field_names_match_the_frontend_sample() -> None:
    """验证实时点位条目字段名与前端样本定义一致。"""
    text = DATASOURCE_CONTRACT.read_text(encoding="utf-8")
    for field in (KEY_VALUE, KEY_TIMESTAMP_MS, KEY_QUALITY, KEY_ERROR):
        assert f"{field}:" in text


def test_the_hub_does_not_know_the_code_that_guards_dashboards() -> None:
    """验证实时枢纽不硬编码大屏权限码。"""
    assert all(
        TOPIC_REQUIRED_CODE not in hub_text(path)
        for path in sorted(HUB.rglob("*.py"))
    )


def test_the_hub_does_not_know_the_collect_topic_namespace() -> None:
    """验证实时枢纽不依赖采集主题命名空间。"""
    namespace = f"{COLLECT_PREFIX}{TOPIC_SEPARATOR}"
    assert all(
        namespace not in hub_text(path) for path in sorted(HUB.rglob("*.py"))
    )


def test_the_hub_does_not_know_the_code_that_guards_collect_sources() -> None:
    """验证实时枢纽不硬编码采集数据源权限码。"""
    assert all(
        COLLECT_CODE not in hub_text(path) for path in sorted(HUB.rglob("*.py"))
    )


def test_the_two_lanes_reconcile_under_different_publisher_names() -> None:
    """验证大屏、采集与台账三条链路使用不同的发布方标识。"""
    assert len({PUBLISHER_NAME, COLLECT_PUBLISHER, DATASET_PUBLISHER}) == 3


def test_the_two_topic_namespaces_do_not_collide() -> None:
    """验证大屏、采集与台账的主题命名空间前缀互不冲突。"""
    assert len({TOPIC_PREFIX, COLLECT_PREFIX, DATASET_PREFIX}) == 3


def test_the_hub_does_not_know_the_dataset_topic_namespace() -> None:
    """验证实时枢纽不依赖台账主题命名空间与权限码。"""
    namespace = f"{DATASET_PREFIX}{TOPIC_SEPARATOR}"
    assert all(
        namespace not in hub_text(path) and DATASET_CODE not in hub_text(path)
        for path in sorted(HUB.rglob("*.py"))
    )
