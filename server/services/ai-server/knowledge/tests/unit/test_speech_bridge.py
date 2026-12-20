"""验证语音中继编排的帧转发、信封格式、收口、时限与错误处理契约。"""

import asyncio
from collections.abc import Callable
from time import monotonic

from knowledge_server.apps.speech.errors import AsrUnavailable
from knowledge_server.apps.speech.services.bridge import (
    BrowserGone,
    ClientFrame,
    RelayLimits,
    relay,
)
from knowledge_server.apps.speech.services.protocol import (
    CLOSE_ASR_UNAVAILABLE,
    CLOSE_BAD_FRAME,
    CLOSE_INTERNAL_ERROR,
    CLOSE_NORMAL,
    STAGE_FINAL,
    STAGE_PARTIAL,
    Transcript,
)

STOP = '{"action":"stop"}'  # 停止语音会话指令帧
CANCEL = '{"action":"cancel"}'  # 取消语音会话指令帧
READY = {"type": "system", "event": "ready"}  # 就绪事件信封
DONE = {"type": "system", "event": "done"}  # 完成事件信封
GONE = object()  # 连接断开哨兵对象
LIMITS = RelayLimits(  # 默认测试中继时限配置
    final_timeout_s=0.3, idle_timeout_s=0.2, max_utterance_s=60.0, poll_s=0.02
)


class FakeSocket:
    """模拟浏览器语音连接以供中继测试驱动与断言。"""

    def __init__(self, *frames: ClientFrame) -> None:
        """初始化模拟连接并预置待接收帧。Args: frames。"""
        self._queue: asyncio.Queue[ClientFrame | object] = asyncio.Queue()
        for one in frames:
            self._queue.put_nowait(one)
        self.sent: list[dict[str, object]] = []
        self.closed_with: int | None = None
        self.on_frame: Callable[[int], None] | None = None
        self._delivered = 0

    def push(self, frame: ClientFrame | object) -> None:
        """向模拟连接追加待接收帧或断开哨兵。Args: frame。"""
        self._queue.put_nowait(frame)

    async def receive(self) -> ClientFrame:
        """读取下一条客户端帧并在遇断开哨兵时抛出断开异常。"""
        item = await self._queue.get()
        if item is GONE:
            raise BrowserGone
        if self.on_frame is not None:
            self.on_frame(self._delivered)
        self._delivered += 1
        return item  # type: ignore[return-value]  # 队列里除 GONE 只放帧

    async def send_json(self, message: dict[str, object]) -> None:
        """记录中继下发的 JSON 信封消息。Args: message。"""
        self.sent.append(message)

    async def close(self, code: int) -> None:
        """记录模拟连接的关闭状态码。Args: code。"""
        self.closed_with = code

    def stages(self) -> list[tuple[object, object]]:
        """提取已下发数据帧的阶段与文本序列。"""
        return [
            (one["payload"]["stage"], one["payload"]["text"])  # type: ignore[index]  # 只挑 data 帧
            for one in self.sent
            if one["type"] == "data"
        ]


class FakeLeg:
    """模拟语音识别后端会话并按预设场景生成识别结果。"""

    def __init__(
        self,
        *,
        partials: dict[int, str] | None = None,
        final: str | None = None,
        error_after: int | None = None,
        raise_on_audio: Exception | None = None,
        final_delay_s: float = 0.0,
    ) -> None:
        """初始化模拟识别会话的响应与异常场景。

        Args: partials, final, error_after, raise_on_audio, final_delay_s。
        """
        self._partials = partials or {}
        self._final = final
        self._error_after = error_after
        self._raise_on_audio = raise_on_audio
        self._final_delay_s = final_delay_s
        self._queue: asyncio.Queue[Transcript | Exception] = asyncio.Queue()
        self._text = ""
        self.audio: list[bytes] = []
        self.is_finished = False
        self.is_closed = False

    async def send_audio(self, pcm: bytes) -> None:
        """接收音频帧并按配置触发增量结果、错误或异常。Args: pcm。"""
        if self._raise_on_audio is not None:
            raise self._raise_on_audio
        self.audio.append(pcm)
        index = len(self.audio)
        if index in self._partials:
            self._text = self._partials[index]
            self._queue.put_nowait(Transcript(STAGE_PARTIAL, self._text))
        if self._error_after is not None and index >= self._error_after:
            self._queue.put_nowait(AsrUnavailable("语音识别服务中途断开了"))

    async def finish(self) -> None:
        """结束音频输入并按配置投递终稿结果。"""
        self.is_finished = True
        if self._final is None:
            return
        if self._final_delay_s <= 0:
            self._deliver_final(self._final)
            return
        asyncio.get_running_loop().call_later(
            self._final_delay_s, self._deliver_final, self._final
        )

    def _deliver_final(self, text: str) -> None:
        """写入并投递终稿识别结果。Args: text。"""
        self._text = text
        self._queue.put_nowait(Transcript(STAGE_FINAL, text))

    async def next_transcript(self, *, timeout_s: float) -> Transcript | None:
        """在超时窗口内获取下一条识别结果或异常。Args: timeout_s。"""
        try:
            async with asyncio.timeout(timeout_s):
                item = await self._queue.get()
        except TimeoutError:
            return None
        if isinstance(item, Exception):
            raise item
        return item

    def transcript(self) -> str:
        """获取当前已累计的识别文本。"""
        return self._text

    async def aclose(self) -> None:
        """标记模拟识别会话已关闭。"""
        self.is_closed = True


async def _run(socket: FakeSocket, leg: FakeLeg, **overrides: float) -> None:
    """按覆盖时限运行一次中继流程。Args: socket, leg, overrides。"""

    async def open_leg() -> FakeLeg:
        """返回预设的模拟识别会话。"""
        return leg

    limits = LIMITS
    if overrides:
        limits = RelayLimits(
            **{
                **LIMITS.__dict__,
                **overrides,
            }  # pyright: ignore[reportArgumentType]
        )
    await relay(socket, open_leg, limits)


async def test_frames_sent_before_ready_are_forwarded_in_order() -> None:
    """验证就绪前到达的音频帧按顺序完整转发且首条响应为就绪事件。"""
    socket = FakeSocket(b"a", b"b", STOP)
    leg = FakeLeg(final="好")
    await _run(socket, leg)
    assert leg.audio == [b"a", b"b"]
    assert socket.sent[0] == READY


async def test_partial_and_final_frames_carry_the_whole_text() -> None:
    """验证增量与终稿数据帧均携带完整累计文本与正确信封结构。"""
    socket = FakeSocket(b"a", b"b", STOP)
    leg = FakeLeg(partials={1: "冷", 2: "冷却"}, final="冷却水。")
    await _run(socket, leg)
    assert socket.stages() == [
        (STAGE_PARTIAL, "冷"),
        (STAGE_PARTIAL, "冷却"),
        (STAGE_FINAL, "冷却水。"),
    ]
    assert socket.sent[1] == {
        "type": "data",
        "payload": {"stage": STAGE_PARTIAL, "text": "冷"},
    }


async def test_stop_ends_with_final_then_done_then_a_normal_close() -> None:
    """验证停止指令依次输出终稿、完成事件并正常关闭会话。"""
    socket = FakeSocket(b"a", STOP)
    leg = FakeLeg(final="好")
    await _run(socket, leg)
    assert socket.sent[-2:] == [
        {"type": "data", "payload": {"stage": STAGE_FINAL, "text": "好"}},
        DONE,
    ]
    assert socket.closed_with == CLOSE_NORMAL
    assert leg.is_finished
    assert leg.is_closed


async def test_cancel_skips_the_final_and_closes_normally() -> None:
    """验证取消指令跳过终稿与完成事件并正常关闭会话。"""
    socket = FakeSocket(b"a", CANCEL)
    leg = FakeLeg(final="不该出现")
    await _run(socket, leg)
    assert DONE not in socket.sent
    assert socket.stages() == []
    assert socket.closed_with == CLOSE_NORMAL
    assert leg.is_finished is False
    assert leg.is_closed


async def test_a_browser_that_goes_quiet_is_closed_without_done() -> None:
    """验证客户端静默超时后不发完成事件并正常关闭会话。"""
    socket = FakeSocket(b"a")
    leg = FakeLeg(final="不该出现")
    await _run(socket, leg)
    assert DONE not in socket.sent
    assert socket.closed_with == CLOSE_NORMAL
    assert leg.is_finished is False


async def test_the_utterance_cap_acts_as_stop() -> None:
    """验证单句时长达到上限时按停止流程收口并停止转发后续音频。"""
    socket = FakeSocket(b"a", b"b", b"c")
    leg = FakeLeg(final="到此为止")
    shift = [0.0]

    def jump(index: int) -> None:
        """在指定帧序号处推进模拟时钟以触发时长上限。Args: index。"""
        if index == 1:
            shift[0] = 100.0

    socket.on_frame = jump

    async def open_leg() -> FakeLeg:
        """返回预设的模拟识别会话。"""
        return leg

    await relay(socket, open_leg, LIMITS, clock=lambda: monotonic() + shift[0])
    assert leg.audio == [b"a"]
    assert leg.is_finished
    assert socket.sent[-1] == DONE
    assert socket.closed_with == CLOSE_NORMAL


async def test_a_late_final_is_not_preempted_by_the_streaming_poll() -> None:
    """验证收口后晚到的终稿在终稿超时内仍可正确返回而不被轮询提前截断。"""
    socket = FakeSocket(b"a")
    asyncio.get_running_loop().call_later(0.03, socket.push, STOP)
    leg = FakeLeg(final="好。", final_delay_s=0.08)
    await _run(socket, leg, final_timeout_s=0.5, poll_s=0.02)
    assert socket.stages() == [(STAGE_FINAL, "好。")]
    assert socket.sent[-1] == DONE


async def test_final_timeout_hands_over_what_we_have() -> None:
    """验证终稿超时时以当前文本作为终稿输出并完成会话收口。"""
    socket = FakeSocket(b"a", STOP)
    leg = FakeLeg(partials={1: "冷却"})
    await _run(socket, leg, final_timeout_s=0.1)
    assert socket.stages() == [(STAGE_PARTIAL, "冷却"), (STAGE_FINAL, "冷却")]
    assert socket.sent[-1] == DONE
    assert socket.closed_with == CLOSE_NORMAL


async def test_a_dropped_asr_leg_yields_an_error_frame_and_1013() -> None:
    """验证识别后端中途断开时返回错误帧并以 1013 关闭会话。"""
    socket = FakeSocket(b"a")
    leg = FakeLeg(error_after=1)
    await _run(socket, leg)
    error = socket.sent[-1]
    assert error["type"] == "error"
    assert error["code"] == AsrUnavailable.code
    assert socket.closed_with == CLOSE_ASR_UNAVAILABLE
    assert leg.is_closed


async def test_an_unreachable_asr_yields_an_error_frame_and_1013() -> None:
    """验证识别后端不可达时返回错误帧并以 1013 关闭会话。"""
    socket = FakeSocket(b"a")

    async def open_leg() -> FakeLeg:
        """模拟识别后端连接不可用异常。"""
        raise AsrUnavailable("这套部署的语音识别此刻不可用")

    await relay(socket, open_leg, LIMITS)
    assert READY not in socket.sent
    assert socket.sent[-1]["type"] == "error"
    assert socket.closed_with == CLOSE_ASR_UNAVAILABLE


async def test_an_unknown_action_is_refused_with_an_error_frame() -> None:
    """验证未知控制指令返回错误帧并按非法帧状态码关闭。"""
    socket = FakeSocket('{"action":"jump"}')
    leg = FakeLeg()
    await _run(socket, leg)
    assert socket.sent[-1]["type"] == "error"
    assert socket.closed_with == CLOSE_BAD_FRAME


async def test_a_relay_failure_is_reported_as_1011() -> None:
    """验证中继内部异常返回错误帧并以 1011 关闭并回收会话。"""
    socket = FakeSocket(b"a")
    leg = FakeLeg(raise_on_audio=RuntimeError("boom"))
    await _run(socket, leg)
    assert socket.sent[-1]["type"] == "error"
    assert socket.closed_with == CLOSE_INTERNAL_ERROR
    assert leg.is_closed


async def test_a_browser_that_vanishes_leaves_nothing_half_open() -> None:
    """验证客户端异常断开时正确回收识别会话资源。"""
    socket = FakeSocket(b"a", GONE)  # type: ignore[arg-type]  # 哨兵
    leg = FakeLeg()
    await _run(socket, leg)
    assert socket.closed_with is None
    assert leg.is_closed
