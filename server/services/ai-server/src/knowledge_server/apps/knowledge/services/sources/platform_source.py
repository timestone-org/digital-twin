"""提供从业务平台 HTTP 接口分页拉取记录并试读样例的知识来源实现。"""

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from http import HTTPStatus
from typing import Any, cast

import httpx

from knowledge_server.apps.knowledge.errors import (
    SourceAccessDenied,
    SourceIdentityExpired,
    SourceReadFailed,
)
from knowledge_server.apps.knowledge.models.document import TITLE_MAX_LENGTH
from knowledge_server.apps.knowledge.schemas.source_config import (
    PlatformSourceConfig,
    PlatformSourcePreview,
    PlatformSourcePreviewSample,
    check_platform_source_path,
)
from knowledge_server.apps.knowledge.services.parsing import RawItem
from knowledge_server.apps.knowledge.services.sources.ports import (
    DiscoveredItem,
    DiscoveredPage,
    IdentityRefresher,
    SourceUnavailable,
)
from lib.errors import DependencyUnavailable, ValidationFailed

PLATFORM_KIND = "platform"  # 平台来源类型标识

PAGE_SIZE = 50  # 单页拉取记录数上限
MAX_ITEM_CHARS = 20_000  # 单条记录正文字符上限
_SUFFIX = ".md"  # 生成条目的默认后缀
TEMPORARY_HTTP_STATUSES = (  # 视为临时故障的 HTTP 状态码
    HTTPStatus.REQUEST_TIMEOUT,
    HTTPStatus.TOO_MANY_REQUESTS,
    HTTPStatus.INTERNAL_SERVER_ERROR,
    HTTPStatus.BAD_GATEWAY,
    HTTPStatus.SERVICE_UNAVAILABLE,
    HTTPStatus.GATEWAY_TIMEOUT,
)

_SCHEMA: Mapping[str, Any] = {  # 平台来源配置校验结构
    "type": "object",
    "additionalProperties": False,
    "required": ["path"],
    "properties": {
        "path": {
            "type": "string",
            "minLength": 1,
            "pattern": "^/(?!/)",
            "title": "平台路径",
            "description": "只收路径不收完整 URL",
        },
        "id_field": {
            "type": "string",
            "title": "行标识字段",
            "default": "row_id",
        },
        "title_field": {"type": "string", "title": "标题字段", "default": ""},
        "page_param": {
            "type": "string",
            "title": "页码参数名",
            "default": "page",
        },
        "size_param": {
            "type": "string",
            "title": "每页条数参数名",
            "default": "size",
        },
    },
}


def _config(raw: Mapping[str, Any], key: str, fallback: str) -> str:
    """读取配置项的字符串值，缺失或为空时返回默认值。

    Args: raw, key, fallback。
    """
    value = raw.get(key)
    return value if isinstance(value, str) and value else fallback


def _rows(
    body: object, *, should_reject_cursor: bool = False
) -> list[Mapping[str, Any]]:
    """从平台响应信封中提取记录列表。

    Args: body, should_reject_cursor。
    """
    if not isinstance(body, dict):
        raise SourceReadFailed("来源响应格式无效，请检查平台路径后重新同步")
    data = cast("dict[str, object]", body).get("data")
    if isinstance(data, list):
        items = cast("list[object]", data)
    elif isinstance(data, dict):
        page = cast("dict[str, object]", data)
        if should_reject_cursor and {"next", "has_more"} <= page.keys():
            raise ValidationFailed(
                "平台来源暂不支持游标分页，请选择页码分页接口"
            )
        items = page.get("items")
    else:
        raise SourceReadFailed("来源响应格式无效，请检查平台路径后重新同步")
    if not isinstance(items, list):
        raise SourceReadFailed("来源记录格式无效，请检查平台路径后重新同步")
    given = cast("list[object]", items)
    if any(not isinstance(one, dict) for one in given):
        raise SourceReadFailed("来源记录格式无效，请检查平台路径后重新同步")
    return cast("list[Mapping[str, Any]]", given)


def _rendered(row: Mapping[str, Any]) -> bytes:
    """将单条记录序列化为待检索的文本字节内容。

    Args: row。
    """
    parts: list[str] = []
    for key, value in row.items():
        if value is None or value == "":
            continue
        rendered = (
            json.dumps(value, ensure_ascii=False)
            if isinstance(value, (dict, list))
            else str(value)
        )
        parts.append(f"{key}：{rendered}")
    return "\n".join(parts)[:MAX_ITEM_CHARS].encode("utf-8")


@dataclass(frozen=True)
class PlatformSource:
    """按配置路径从业务平台分页拉取记录的知识来源。"""

    client: httpx.AsyncClient
    headers: Mapping[str, str]
    identity: IdentityRefresher | None = None
    kind: str = PLATFORM_KIND

    def config_schema(self) -> Mapping[str, Any]:
        """返回平台来源的配置校验结构。"""
        return _SCHEMA

    async def preview(
        self, config: PlatformSourceConfig
    ) -> PlatformSourcePreview:
        """按配置试读平台接口的首条记录样例。Args: config。"""
        _check_preview_path(config.path)
        raw = config.model_dump()
        rows = await self._page(raw, 1, is_preview=True)
        return PlatformSourcePreview(
            sample=_sample(raw, rows[0]) if rows else None
        )

    async def discover(
        self, config: Mapping[str, Any], cursor: str | None
    ) -> DiscoveredPage:
        """从指定页码游标分页拉取记录及内容。

        Args: config, cursor。
        """
        page = int(cursor) if cursor and cursor.isdigit() else 1
        rows = await self._page(config, page)
        items = tuple(_item(config, one) for one in rows)
        more = str(page + 1) if len(rows) >= PAGE_SIZE else None
        return DiscoveredPage(items=items, cursor=more)

    async def _page(
        self, config: Mapping[str, Any], page: int, *, is_preview: bool = False
    ) -> list[Mapping[str, Any]]:
        """请求指定页码的平台记录列表。

        Args: config, page, is_preview。
        """
        path = _config(config, "path", "")
        check_platform_source_path(path)
        params = {
            _config(config, "page_param", "page"): str(page),
            _config(config, "size_param", "size"): (
                "1" if is_preview else str(PAGE_SIZE)
            ),
        }
        headers = await self._request_headers()
        try:
            answer = await self.client.get(path, params=params, headers=headers)
            answer.raise_for_status()
        except httpx.HTTPStatusError as error:
            _reject_status(error.response.status_code)
            raise SourceUnavailable("来源暂时不可用，请稍后重新同步") from error
        except (
            httpx.TimeoutException,
            httpx.NetworkError,
            httpx.RemoteProtocolError,
        ) as error:
            raise SourceUnavailable("来源暂时不可用，请稍后重新同步") from error
        except (httpx.HTTPError, httpx.InvalidURL) as error:
            raise SourceReadFailed(
                "无法读取来源，请检查来源配置后重新同步"
            ) from error
        try:
            return _rows(answer.json(), should_reject_cursor=True)
        except ValueError as error:
            raise SourceReadFailed(
                "来源响应不是有效 JSON，请检查平台路径后重新同步"
            ) from error

    async def _request_headers(self) -> dict[str, str]:
        """生成请求头并在需要时刷新即将到期的身份凭证。"""
        base = dict(self.headers)
        if self.identity is None:
            return base
        try:
            return await self.identity.fresh(base)
        except DependencyUnavailable as error:
            cause = error.__cause__
            if isinstance(cause, httpx.HTTPStatusError):
                _reject_status(cause.response.status_code)
            raise SourceUnavailable("来源暂时不可用，请稍后重新同步") from error

    async def fetch(self, config: Mapping[str, Any], ref: str) -> RawItem:
        """不支持单独拉取原件，调用时始终拒绝。

        Args: config, ref。
        """
        del config, ref
        raise SourceReadFailed("这一路来源不支持单独读取原件，请重新同步来源")


def _check_preview_path(path: str) -> None:
    """校验试读路径是否属于业务平台公开接口。Args: path。"""
    try:
        parsed = httpx.URL(path)
    except httpx.InvalidURL as error:
        raise ValidationFailed("请输入有效的业务平台接口路径") from error
    if (
        not path.startswith("/api/v1/platform/")
        or not parsed.path.startswith("/api/v1/platform/")
        or "\\" in parsed.path
        or {".", ".."}.intersection(parsed.path.split("/"))
    ):
        raise ValidationFailed("试读只支持 /api/v1/platform/ 下的业务接口")
    check_platform_source_path(path)


def _sample(
    config: Mapping[str, Any], row: Mapping[str, Any]
) -> PlatformSourcePreviewSample:
    """根据配置规则提取样例记录的标识与标题。Args: config, row。"""
    try:
        identity = _row_identity(config, row)
    except SourceReadFailed as error:
        raise ValidationFailed(
            "样例缺少有效的行标识，请核对行标识字段（须为非空字符串或整数）"
        ) from error
    title = _configured_title(config, row)
    return PlatformSourcePreviewSample(
        id=identity,
        title=_title_of(title, identity),
        is_title_fallback=not title.strip(),
    )


def _item(config: Mapping[str, Any], row: Mapping[str, Any]) -> DiscoveredItem:
    """将单条平台记录转换为待摄取条目。

    Args: config, row。
    """
    identity = _row_identity(config, row)
    title = _configured_title(config, row)
    content = _rendered(row)
    return DiscoveredItem(
        external_ref=identity,
        title=f"{_title_of(title, identity)}{_SUFFIX}",
        media_type="text/markdown",
        byte_size=len(content),
        content=content,
    )


def _row_identity(config: Mapping[str, Any], row: Mapping[str, Any]) -> str:
    """按配置字段提取并校验记录标识。

    Args: config, row。
    """
    return _identity_of(row.get(_config(config, "id_field", "row_id")))


def _configured_title(config: Mapping[str, Any], row: Mapping[str, Any]) -> str:
    """按配置字段提取记录标题文本。

    Args: config, row。
    """
    field = _config(config, "title_field", "")
    value = row.get(field) if field else None
    return str(value) if value is not None else ""


def _title_of(title: str, identity: str) -> str:
    """生成单行且长度受限的条目标题，缺失时回退为记录标识。

    Args: title, identity。
    """
    flat = " ".join(title.split()) or " ".join(identity.split())
    return flat[: TITLE_MAX_LENGTH - len(_SUFFIX)]


def _identity_of(value: object) -> str:
    """校验并返回非空且稳定的记录标识文本。Args: value。"""
    if isinstance(value, str) and value.strip():
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    raise SourceReadFailed(
        "来源记录缺少有效的行标识，请检查行标识字段配置后重新同步"
    )


def _reject_status(status: int) -> None:
    """将不可恢复的上游拒绝转换为安全的领域错误。Args: status。"""
    if status == HTTPStatus.UNAUTHORIZED:
        raise SourceIdentityExpired("来源读取身份已失效，请重新登录后同步")
    if status == HTTPStatus.FORBIDDEN:
        raise SourceAccessDenied("没有读取平台来源的权限，请联系管理员授权")
    if status not in TEMPORARY_HTTP_STATUSES:
        raise SourceReadFailed("无法读取来源，请检查来源配置后重新同步")


def rows_of(page: DiscoveredPage) -> Sequence[DiscoveredItem]:
    """返回分页结果中的全部条目。

    Args: page。
    """
    return page.items
