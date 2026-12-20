"""定义西门子 S7 异步客户端协议与适配器。"""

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

_AREA_MAP: dict[S7ProtocolArea, Area] = {  # 协议存储区到客户端枚举的映射
    "db": Area.DB,
    "i": Area.PE,
    "q": Area.PA,
    "m": Area.MK,
}


class S7TransportFailure(ConnectionError):
    """表示 S7 连接中断、握手失败或网络超时。"""


class S7AuthRejected(PermissionError):
    """表示 PLC 拒绝认证或访问权限。"""


class S7AreaAccessRejected(ValueError):
    """表示单个存储区或 DB 块读取被 PLC 拒绝。"""


class S7Client(Protocol):
    """定义 S7 驱动依赖的最小异步客户端接口。"""

    async def connect(self) -> None:
        """建立与 PLC 的异步连接。"""
        ...

    async def disconnect(self) -> None:
        """断开与 PLC 的异步连接。"""
        ...

    def is_connected(self) -> bool:
        """返回当前是否处于已连接状态。"""
        ...

    def pdu_length(self) -> int:
        """返回当前协商的 PDU 字节长度。"""
        ...

    async def read_area(
        self, area: S7ProtocolArea, db_number: int, start: int, size: int
    ) -> bytes:
        """读取指定存储区范围内的原始字节。

        Args: area, db_number, start, size。
        """
        ...


def _tsap_to_rack_slot(remote_tsap: int) -> tuple[int, int, int]:
    """将 16 位远端 TSAP 拆解为连接类型、机架号与槽号三元组。

    Args: remote_tsap。
    """
    return (
        (remote_tsap >> 8) & 0xFF,
        (remote_tsap >> 5) & 0x07,
        remote_tsap & 0x1F,
    )


class Snap7AsyncAdapter:
    """封装西门子 S7 异步连接与存储区读取客户端。"""

    def __init__(
        self,
        *,
        host: str,
        port: int,
        options: S7Options,
        request_timeout_s: float,
    ) -> None:
        """初始化 S7 异步客户端适配器配置。

        Args: host, port, options, request_timeout_s。
        """
        self._host = host
        self._port = port
        self._options = options
        self._request_timeout_ms = max(1, int(request_timeout_s * 1000))
        self._client = Snap7AsyncClient()

    async def connect(self) -> None:
        """按连接配置建立与 PLC 的异步连接。"""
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
        """断开与 PLC 的异步连接并忽略断开异常。"""
        try:
            await self._client.disconnect()
        except (S7Error, OSError):
            return

    def is_connected(self) -> bool:
        """返回客户端当前是否已连接。"""
        return bool(self._client.get_connected())

    def pdu_length(self) -> int:
        """返回当前协商的 PDU 字节长度。"""
        return int(self._client.get_pdu_length())

    async def read_area(
        self, area: S7ProtocolArea, db_number: int, start: int, size: int
    ) -> bytes:
        """读取指定存储区与偏移范围的原始字节数据。

        Args: area, db_number, start, size。
        """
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
