"""提供数据源端点的 TCP 可达性探测能力。"""

import asyncio
import contextlib
from collections.abc import Sequence
from urllib.parse import urlparse

from collectwire import PlanSource

PROBE_TIMEOUT_S = 5.0  # 单次连通性探测超时秒数


def endpoint_target(endpoint: str) -> tuple[str, int] | None:
    """从端点字符串提取主机与端口，无法解析时返回 None。

    Args: endpoint。
    """
    try:
        parsed = urlparse(endpoint)
        host = parsed.hostname
        port = parsed.port
    except ValueError:
        return None
    if not host or port is None:
        return None
    return host, port


async def is_reachable(host: str, port: int, *, timeout_s: float) -> bool:
    """探测目标主机与端口在超时预算内是否可达。

    Args: host, port, timeout_s。
    """
    writer = None
    try:
        async with asyncio.timeout(timeout_s):
            _, writer = await asyncio.open_connection(host, port)
    except (OSError, TimeoutError):
        return False
    finally:
        if writer is not None:
            writer.close()
            with contextlib.suppress(OSError, TimeoutError):
                await writer.wait_closed()
    return True


async def unreachable_codes(
    sources: Sequence[PlanSource], *, timeout_s: float = PROBE_TIMEOUT_S
) -> list[str]:
    """并发探测全部数据源并返回不可达数据源编码列表。

    Args: sources, timeout_s。
    """
    targets = [(source, endpoint_target(source.endpoint)) for source in sources]
    probes = [
        is_reachable(target[0], target[1], timeout_s=timeout_s)
        for _, target in targets
        if target is not None
    ]
    results = await asyncio.gather(*probes)
    codes = [source.code for source, target in targets if target is not None]
    return [code for code, ok in zip(codes, results, strict=True) if not ok]
