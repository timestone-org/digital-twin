"""本地西门子 S7 PLC 模拟器：零风险联调采集配置、DB 块实时值与历史归档。

默认监听 `127.0.0.1:1102`，内存预置 DB1（200 Smart V 区）、DB10（产线块）、
DB20（能耗块）与 M/I/Q 存储区，并按秒更新工艺曲线，绝不连接任何现场设备。

运行方式：
    uv run --project server --package collector-server \\
        python server/services/collector-server/scripts/s7_simulator.py
"""

from __future__ import annotations

import argparse
import math
import signal
import struct
import sys
import time
from dataclasses import dataclass

from snap7 import Server
from snap7.type import SrvArea

DEFAULT_HOST = "127.0.0.1"
DEFAULT_PORT = 1102
UPDATE_INTERVAL_S = 1.0
ALARM_CYCLE_COUNT = 30
ALARM_TRIGGER_OFFSET = 29


@dataclass
class SimulatorMemory:
    """模拟器持有的各西门子存储区字节缓冲。"""

    db1: bytearray
    db10: bytearray
    db20: bytearray
    mk: bytearray
    pe: bytearray
    pa: bytearray


def create_memory() -> SimulatorMemory:
    """初始化与典型产线 DB 块一致的内存结构。"""
    memory = SimulatorMemory(
        db1=bytearray(64),
        db10=bytearray(128),
        db20=bytearray(64),
        mk=bytearray(32),
        pe=bytearray(16),
        pa=bytearray(16),
    )
    update_memory(memory, tick=0)
    return memory


def update_memory(memory: SimulatorMemory, *, tick: int) -> None:
    """按周期写入平滑变化的模拟工艺数据。

    DB10 布局（非优化块）：
    - 0  (float32): 炉膛温度 (℃), 约 180 ± 5
    - 4  (float32): 出口压力 (MPa), 约 0.65 ± 0.05
    - 8  (int16):   电机转速 (rpm), 约 1450 ± 30
    - 10 (uint16):  累计产量 (件), 随 tick 递增
    - 12 (bool .0): 产线运行标志 (True)
    - 12 (bool .1): 故障告警位 (每 30 拍短暂置 True)
    - 14 (string[20]): 当前批次号 (如 BATCH-2026-01)
    - 36 (int32):   累计运行时长 (秒)

    DB1 / V 区布局（S7-200 Smart）：
    - 0  (uint16):  变频器频率 * 10
    - 4  (float32): 冷却水温度 (℃)

    Args: memory, tick。
    """
    angle = tick * 0.25
    temperature = 180.0 + 5.0 * math.sin(angle)
    pressure = 0.65 + 0.05 * math.cos(angle)
    rpm = int(1450 + 30 * math.sin(angle / 2))
    produced = (1000 + tick * 2) % 65_535
    is_alarm = (tick % ALARM_CYCLE_COUNT) == ALARM_TRIGGER_OFFSET
    flags = 0x01 | (0x02 if is_alarm else 0x00)
    batch_code = f"BATCH-{(tick // 60) + 1:04d}".encode("ascii")

    struct.pack_into(
        ">ffhH", memory.db10, 0, temperature, pressure, rpm, produced
    )
    memory.db10[12] = flags
    memory.db10[14] = 20
    memory.db10[15] = len(batch_code)
    memory.db10[16 : 16 + len(batch_code)] = batch_code
    struct.pack_into(">i", memory.db10, 36, tick)

    struct.pack_into(">d", memory.db20, 0, 1234.5 + tick * 0.15)
    struct.pack_into(">I", memory.db20, 8, 500 + tick)

    struct.pack_into(">H", memory.db1, 0, int(500 + 25 * math.sin(angle)))
    struct.pack_into(">f", memory.db1, 4, 24.5 + 1.5 * math.cos(angle))

    memory.mk[0] = flags
    memory.pe[0] = 0x05
    memory.pa[0] = 0x01


def run_simulator(host: str, port: int) -> int:
    """启动本地模拟 S7 服务器直到收到退出信号。

    Args: host, port。
    """
    memory = create_memory()
    server = Server()
    server.register_area(SrvArea.DB, 1, memory.db1)
    server.register_area(SrvArea.DB, 10, memory.db10)
    server.register_area(SrvArea.DB, 20, memory.db20)
    server.register_area(SrvArea.MK, 0, memory.mk)
    server.register_area(SrvArea.PE, 0, memory.pe)
    server.register_area(SrvArea.PA, 0, memory.pa)

    stop_requested = False

    def handle_signal(_signum: int, _frame: object) -> None:
        nonlocal stop_requested
        stop_requested = True

    signal.signal(signal.SIGINT, handle_signal)
    signal.signal(signal.SIGTERM, handle_signal)
    server.start_to(host, port)
    sys.stdout.write(
        f"S7 PLC 模拟器已启动：s7://{host}:{port}（DB1/DB10/DB20/M/I/Q）\n"
    )
    sys.stdout.flush()
    tick = 0
    try:
        while not stop_requested:
            time.sleep(UPDATE_INTERVAL_S)
            tick += 1
            update_memory(memory, tick=tick)
    finally:
        server.stop()
        server.destroy()
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="本地西门子 S7 PLC 模拟器")
    parser.add_argument("--host", default=DEFAULT_HOST)
    parser.add_argument("--port", type=int, default=DEFAULT_PORT)
    args = parser.parse_args()
    return run_simulator(str(args.host), int(args.port))


if __name__ == "__main__":
    raise SystemExit(main())
