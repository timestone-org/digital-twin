"""提供知识库只读查询客户端。"""

from http import HTTPStatus
from typing import Any, Final, cast

import httpx

from ai_assistant.upstream.delegated_http import (
    DelegatedEnvelopeClient,
    path_segment,
    said,
    status_of,
)
from lib.errors import AppError, DependencyUnavailable
from lib.logging import get_logger

_logger = get_logger("assistant.upstream.knowledge")

MISSING_CHUNK_CODE: Final[int] = 42318  # 知识块不存在业务错误码
_BASES = "/api/v1/knowledge/knowledge-bases"  # 知识库基础端点


class KnowledgeUnavailable(DependencyUnavailable):
    """表示知识库请求失败或不可用，携带可选上游状态码。"""

    code = 52211

    def __init__(self, message: str, *, upstream_status: int | None = None):
        """初始化异常消息与可选的上游状态码。

        Args: message, upstream_status。
        """
        super().__init__(message)
        self.upstream_status = upstream_status


class KnowledgeObjectNotFound(AppError):
    """指定知识块已不属于本次读取的知识库。"""

    code = 42204
    http_status = 404


class KnowledgeClient(DelegatedEnvelopeClient):
    """以调用者身份访问知识库只读接口。"""

    async def list_bases(
        self, headers: dict[str, str], *, page: int = 1, size: int = 20
    ) -> object:
        """分页列出当前用户可见的知识库。

        Args: headers, page, size。
        """
        return await self._call(
            "GET", _BASES, headers, params={"page": page, "size": size}
        )

    async def search(
        self, headers: dict[str, str], base_id: str, body: dict[str, Any]
    ) -> object:
        """在指定知识库中执行检索。

        Args: headers, base_id, body。
        """
        return await self._call(
            "POST",
            f"{_BASES}/{path_segment(base_id)}:search",
            headers,
            json=body,
        )

    async def read_chunk(
        self,
        headers: dict[str, str],
        base_id: str,
        chunk_id: str,
        window: tuple[int, int] = (0, 4000),
    ) -> object:
        """按调用者身份读取知识块正文窗口。

        Args: headers, base_id, chunk_id, window。
        """
        base = path_segment(base_id)
        chunk = path_segment(chunk_id)
        try:
            return await self._call(
                "GET",
                f"{_BASES}/{base}/chunks/{chunk}",
                headers,
                params={"offset": window[0], "limit": window[1]},
            )
        except KnowledgeUnavailable as error:
            if (
                error.upstream_status == HTTPStatus.NOT_FOUND
                and _missing_chunk(error.__cause__)
            ):
                raise KnowledgeObjectNotFound(
                    "知识块不存在，请重新检索取得当前块身份"
                ) from error
            raise

    def _translate_error(
        self, path: str, error: Exception
    ) -> KnowledgeUnavailable:
        """记录知识库请求失败日志并转换为不可用异常。

        Args: path, error。
        """
        _logger.warning(
            "knowledge_call_failed",
            "打知识库失败",
            path=path,
            error_type=type(error).__name__,
        )
        return KnowledgeUnavailable(
            _reason(error), upstream_status=status_of(error)
        )


def _reason(error: Exception) -> str:
    """将上游调用异常转换为面向用户的失败说明。

    Args: error。
    """
    if (
        not isinstance(error, httpx.HTTPStatusError)
        or not error.response.is_client_error
    ):
        return "知识库暂时不可用"
    status = error.response.status_code
    return f"知识库回了 {status}{said(error.response)}"


def _missing_chunk(cause: BaseException | None) -> bool:
    """判断异常原因是否为知识块不存在错误。

    Args: cause。
    """
    if not isinstance(cause, httpx.HTTPStatusError):
        return False
    try:
        payload: object = cause.response.json()
    except ValueError:
        return False
    if not isinstance(payload, dict):
        return False
    code = cast("dict[str, object]", payload).get("code")
    return type(code) is int and code == MISSING_CHUNK_CODE
