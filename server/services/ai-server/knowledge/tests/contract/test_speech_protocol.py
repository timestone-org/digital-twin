"""验证语音输入 WebSocket 协议常量与路由契约。"""

import pathlib
import re

from knowledge_server.apps.speech.api import ws
from knowledge_server.apps.speech.services import protocol
from knowledge_server.settings import API_PREFIX

HUB_WS = (  # realtime-hub 路由源码路径
    pathlib.Path(__file__).resolve().parents[4]
    / "realtime-hub"
    / "src"
    / "realtime_hub"
    / "apps"
    / "channel"
    / "api"
    / "ws.py"
)
PROTOCOL_PY = pathlib.Path(protocol.__file__)  # 语音协议常量源码路径


def test_the_ws_path_sits_under_the_service_prefix() -> None:
    """验证语音 WebSocket 路径位于服务前缀之下。"""
    assert f"{API_PREFIX}/speech/ws" == protocol.SPEECH_WS_PATH


def test_the_router_mounts_exactly_that_path() -> None:
    """验证语音路由仅挂载协议声明的 WebSocket 路径。"""
    paths = [getattr(route, "path", "") for route in ws.router.routes]
    assert paths == [protocol.SPEECH_WS_PATH]


def test_the_auth_marker_matches_the_realtime_hub_verbatim() -> None:
    """验证认证子协议标记与实时网关保持一致。"""
    line = next(
        one
        for one in HUB_WS.read_text(encoding="utf-8").splitlines()
        if one.startswith("AUTH_SUBPROTOCOL = ")
    )
    assert line == f'AUTH_SUBPROTOCOL = "{protocol.AUTH_SUBPROTOCOL}"'


def test_every_constant_is_a_plain_literal() -> None:
    """验证对外协议常量均为字面量声明。"""
    source = PROTOCOL_PY.read_text(encoding="utf-8")
    for name in (
        "SPEECH_WS_PATH",
        "AUTH_SUBPROTOCOL",
        "ACTION_STOP",
        "ACTION_CANCEL",
        "EVENT_READY",
        "EVENT_DONE",
        "STAGE_PARTIAL",
        "STAGE_FINAL",
        "CLOSE_UNAUTHENTICATED",
        "CLOSE_ASR_UNAVAILABLE",
        "CLOSE_INTERNAL_ERROR",
    ):
        assert re.search(rf'^{name} = (?:"[^"]+"|\d+)$', source, re.M), name


def test_close_codes_are_distinct() -> None:
    """验证各关闭状态码互不重复。"""
    codes = (
        protocol.CLOSE_NORMAL,
        protocol.CLOSE_BAD_FRAME,
        protocol.CLOSE_UNAUTHENTICATED,
        protocol.CLOSE_INTERNAL_ERROR,
        protocol.CLOSE_ASR_UNAVAILABLE,
    )
    assert len(set(codes)) == len(codes)


def test_actions_and_stages_are_closed_sets() -> None:
    """验证客户端动作与识别阶段保持闭合集合。"""
    assert frozenset({"stop", "cancel"}) == protocol.ACTIONS
    assert protocol.client_action('{"action":"stop"}') == "stop"
    assert protocol.client_action('{"action":"jump"}') is None
    assert protocol.client_action("[]") is None
    assert protocol.client_action("not json") is None
    assert {protocol.STAGE_PARTIAL, protocol.STAGE_FINAL} == {
        "partial",
        "final",
    }
