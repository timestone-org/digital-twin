"""西门子 S7 异步客户端窄适配器：将第三方 `s7` 依赖与异常收口在此。

未来扩展受控写值时，可在本文件的 `S7Client` 与 `Snap7AsyncAdapter` 中
对称增补 `write_area`，其余会话与管线代码无需调整。
"""

from typing import Protocol

from snap7 import AsyncClient as Snap7AsyncClient
from snap7.error import (
    S7AuthenticationError,
    S7ConnectionError,
    S7Error,
    S7ProtocolError,
    S7TimeoutError,
)
from snap7.type import Area, Parameter

from collectwire.s7 import S7Options, S7ProtocolArea

_AREA_MAP: dict[S7ProtocolArea, Area] = {
    "db": Area.DB,
    "i": Area.PE,
    "q": Area.PA,
    "m": Area.MK,
}


class S7TransportFailure(ConnectionError):
    """连接中断、握手失败或网络超时，需由会话心跳触发重连。"""


class S7AuthRejected(PermissionError):
    """PLC 拒绝认证或 PUT/GET 访问权限。"""


class S7AreaAccessRejected(ValueError):
    """单个存储区或 DB 块读取被 PLC 拒绝，不拆整机连接。"""


class S7Client(Protocol):
    """S7 驱动消费的最小异步客户端接口（只读一期，可对称扩展写接口）。"""

    async def connect(self) -> None: ...

    async def disconnect(self) -> None: ...

    def is_connected(self) -> bool: ...

    def pdu_length(self) -> int: ...

    async def read_area(
        self, area: S7ProtocolArea, db_number: int, start: int, size: int
    ) -> bytes: ...


def _tsap_to_rack_slot(remote_tsap: int) -> tuple[int, int, int]:
    """将 16 位远端 TSAP 无损拆解为 `(connection_type, rack, slot)`。

    python-snap7 v3 的 `AsyncClient.connect` 内部按
    `(connection_type << 8) | (rack << 5) | slot` 重算 `remote_tsap`，
    反向拆解可完全通过公开接口精确传递任意 TSAP。
    Args: remote_tsap。
    """
    return (
        (remote_tsap >> 8) & 0xFF,
        (remote_tsap >> 5) & 0x07,
        remote_tsap & 0x1F,
    )


class Snap7AsyncAdapter:
    """`python-snap7` v3 `AsyncClient` 的类型安全薄封装。"""

    def __init__(
        self,
        *,
        host: str,
        port: int,
        options: S7Options,
        request_timeout_s: float,
    ) -> None:
        self._host = host
        self._port = port
        self._options = options
        self._request_timeout_ms = max(1, int(request_timeout_s * 1000))
        self._client = Snap7AsyncClient()

    async def connect(self) -> None:
        self._client.set_param(Parameter.RecvTimeout, self._request_timeout_ms)
        self._client.set_param(
            Parameter.PDURequest, self._options.max_pdu_bytes
        )
        try:
            if self._options.connection_mode == "tsap":
                self._client.set_connection_params(
                    self._host,
                    self._options.local_tsap_int,
                    self._options.remote_tsap_int,
                )
                conn_type, rack, slot = _tsap_to_rack_slot(
                    self._options.remote_tsap_int
                )
                self._client.set_connection_type(conn_type)
                await self._client.connect(
                    self._host, rack, slot, tcp_port=self._port
                )
            else:
                self._client.set_connection_type(
                    self._options.connection_type_code
                )
                await self._client.connect(
                    self._host,
                    self._options.rack,
                    self._options.slot,
                    tcp_port=self._port,
                )
        except S7AuthenticationError as error:
            raise S7AuthRejected("PLC 拒绝 S7 连接认证或权限") from error
        except (S7Error, OSError, TimeoutError) as error:
            raise S7TransportFailure("S7 连接建立失败") from error

    async def disconnect(self) -> None:
        try:
            await self._client.disconnect()
        except (S7Error, OSError):
            return

    def is_connected(self) -> bool:
        return bool(self._client.get_connected())

    def pdu_length(self) -> int:
        return int(self._client.get_pdu_length())

    async def read_area(
        self, area: S7ProtocolArea, db_number: int, start: int, size: int
    ) -> bytes:
        try:
            raw = await self._client.read_area(
                _AREA_MAP[area], db_number, start, size
            )
        except S7AuthenticationError as error:
            raise S7AuthRejected("PLC 拒绝 PUT/GET 读取权限") from error
        except S7ProtocolError as error:
            raise S7AreaAccessRejected(
                "PLC 拒绝读取目标 DB 或存储区"
            ) from error
        except (
            S7ConnectionError,
            S7TimeoutError,
            S7Error,
            OSError,
            TimeoutError,
        ) as error:
            raise S7TransportFailure("S7 读取传输失败") from error
        return bytes(raw)
