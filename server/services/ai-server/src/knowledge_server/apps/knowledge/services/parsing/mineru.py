"""MinerU 外部解析后端，负责将 PDF 与图片原件解析为保结构的文档结果。"""

import asyncio
import base64
import binascii
import json
import time
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Any, Literal, cast

import httpx
from pydantic import SecretStr

from knowledge_server.apps.knowledge.services.parsing.mineru_table import (
    table_rows,
)
from knowledge_server.apps.knowledge.services.parsing.ooxml_guard import (
    is_safe_figure_media_type,
)
from knowledge_server.apps.knowledge.services.parsing.pdf_pages import (
    pdf_page_count,
)
from knowledge_server.apps.knowledge.services.parsing.ports import (
    Block,
    BlockKind,
    ExternalParseFailed,
    Figure,
    Locator,
    ParsedDocument,
    RawItem,
)
from knowledge_server.apps.knowledge.services.parsing.structure import (
    paired,
    path_of,
    pushed,
)

MINERU_KIND = "mineru"  # 后端在注册表中的公开标识

_PIPELINE = "pipeline"  # 外部服务解析管线名称
_POLL_INTERVAL_S = 2.0  # 任务状态轮询间隔（秒）
_CONNECT_TIMEOUT_S = 5.0  # 连接超时时间（秒）
_REQUEST_TIMEOUT_S = 120.0  # 单次请求超时时间（秒）
_MAX_BLOCKS = 20_000  # 单文档最大解析块数
_BBOX_LENGTH = 4  # 版面框坐标分量个数
_PAGE_WINDOW = 32  # 大 PDF 分段远端解析的单窗页数
_DONE = "completed"  # 任务完成状态标识
# 任务失败终态集合
_FAILED_STATUSES = frozenset({"failed", "cancelled", "canceled"})

_NO_CAPTION = "（图，无图注）"  # 无图注插图的占位文本
_NO_TABLE_CAPTION = "（表格截图）"  # 无表注表格截图的占位文本


@dataclass
class _Walk:
    """转换版面条目时的状态容器。"""

    blocks: list[Block] = field(default_factory=list[Block])
    stack: list[tuple[int, str]] = field(default_factory=list[tuple[int, str]])
    ref_prefix: str = ""

    def emit(
        self,
        kind: BlockKind,
        text: str,
        page: int,
        level: int = 0,
        ref: str = "",
    ) -> None:
        """按页码与当前标题路径记录非空块，超出上限时忽略。

        Args: kind, text, page（从 1 起）, level, ref（关联图片引用）。
        """
        body = text.strip()
        if not body or len(self.blocks) >= _MAX_BLOCKS:
            return
        self.blocks.append(
            Block(
                kind=kind,
                text=body,
                level=level,
                locator=Locator(page=page, path=path_of(self.stack)),
                figure_ref=_prefixed_ref(ref, self.ref_prefix),
            )
        )


def _prefixed_ref(ref: str, ref_prefix: str) -> str:
    """按窗口前缀命名非空图片引用以避免跨段重名。Args: ref, ref_prefix。"""
    return f"{ref_prefix}{ref}" if ref and ref_prefix else ref


def _mapping(value: object) -> dict[str, Any]:
    """将未知值收敛为字典，非字典时返回空字典。

    Args: value。
    """
    return cast(dict[str, Any], value) if isinstance(value, dict) else {}


def _strings(value: object) -> list[str]:
    """将未知值收敛为去空白字符串列表。

    Args: value。
    """
    if not isinstance(value, list):
        return []
    return [str(one).strip() for one in cast(list[object], value)]


def _page_of(item: dict[str, Any], offset: int = 0) -> int:
    """将条目页索引转换为从 1 开始的绝对页码。

    Args: item, offset。
    """
    raw = item.get("page_idx")
    return raw + 1 + offset if isinstance(raw, int) else 1 + offset


def _page_offset(items: list[object], start_page: int) -> int:
    """判定分段结果的页码偏移量，兼容相对页索引与绝对页索引。

    Args: items, start_page。
    """
    if start_page <= 0:
        return 0
    indices = [
        raw
        for item in items
        if isinstance((raw := _mapping(item).get("page_idx")), int)
    ]
    if indices and max(indices) < start_page:
        return start_page
    return 0


def _joined(item: dict[str, Any], key: str) -> str:
    """将条目中指定字段的文本列表拼接为单句。

    Args: item, key。
    """
    return " ".join(one for one in _strings(item.get(key)) if one)


def _text_item(walk: _Walk, item: dict[str, Any], page: int) -> None:
    """将文本条目转换为标题或段落块。

    Args: walk, item, page。
    """
    body = str(item.get("text") or "")
    level = item.get("text_level")
    if isinstance(level, int) and level >= 1:
        walk.stack = pushed(walk.stack, level, body.strip())
        walk.emit("heading", body, page, level)
        return
    walk.emit("paragraph", body, page)


def _table_item(walk: _Walk, item: dict[str, Any], page: int) -> None:
    """将表格条目转换为截图块、行块与脚注块。

    Args: walk, item, page。
    """
    caption = _joined(item, "table_caption")
    walk.emit("figure", caption or _NO_TABLE_CAPTION, page, ref=_ref_of(item))
    rows = table_rows(str(item.get("table_body") or ""))
    if len(rows) == 1:
        walk.emit("table_row", " | ".join(one for one in rows[0] if one), page)
    for cells in rows[1:]:
        walk.emit("table_row", paired(rows[0], cells), page)
    walk.emit("caption", _joined(item, "table_footnote"), page)


def _equation_item(walk: _Walk, item: dict[str, Any], page: int) -> None:
    """将公式条目转换为段落块。

    Args: walk, item, page。
    """
    walk.emit("paragraph", str(item.get("text") or ""), page)


def _ref_of(item: dict[str, Any]) -> str:
    """提取条目关联图片的文件名作为引用标识。

    Args: item。
    """
    raw = item.get("img_path")
    return str(raw).rsplit("/", 1)[-1] if isinstance(raw, str) else ""


def _image_caption(item: dict[str, Any]) -> str:
    """提取插图或图表的图注文本。Args: item。"""
    key = "chart_caption" if item.get("type") == "chart" else "image_caption"
    return _joined(item, key)


def _image_item(walk: _Walk, item: dict[str, Any], page: int) -> None:
    """将插图或图表条目转换为引用图片块。

    Args: walk, item, page。
    """
    caption = _image_caption(item)
    walk.emit("figure", caption or _NO_CAPTION, page, ref=_ref_of(item))


# 条目类型对应的块转换函数
_HANDLERS: dict[str, Callable[[_Walk, dict[str, Any], int], None]] = {
    "text": _text_item,
    "equation": _equation_item,
    "image": _image_item,
    "chart": _image_item,
    "table": _table_item,
}


def _append_items(
    walk: _Walk, items: list[object], page_offset: int = 0
) -> None:
    """按页码偏移将版面条目追加转换至状态容器。

    Args: walk, items, page_offset。
    """
    for item in items:
        one = _mapping(item)
        run = _HANDLERS.get(str(one.get("type") or ""))
        if run is not None:
            run(walk, one, _page_of(one, page_offset))


def blocks_of(items: list[object]) -> tuple[Block, ...]:
    """将版面条目列表转换为保结构的块序列。

    Args: items。
    """
    walk = _Walk()
    _append_items(walk, items)
    return tuple(walk.blocks)


def _figures_of(
    one: dict[str, Any],
    items: list[object],
    page_offset: int = 0,
    ref_prefix: str = "",
) -> tuple[Figure, ...]:
    """提取解析结果中的图片并关联页码、图注与版面框。

    Args: one, items, page_offset, ref_prefix。
    """
    raw = one.get("images")
    if not isinstance(raw, dict):
        return ()
    meta = _figure_meta(items, page_offset)
    made: list[Figure] = []
    for name, value in cast(dict[str, object], raw).items():
        content, media = _decoded(value)
        if not content:
            continue
        kind, page, caption, bbox = meta.get(
            str(name), ("image", None, "", None)
        )
        made.append(
            Figure(
                ref=_prefixed_ref(str(name), ref_prefix),
                content=content,
                media_type=media,
                kind=kind,
                page=page,
                caption=caption,
                bbox=bbox,
            )
        )
    return tuple(made)


def _decoded(value: object) -> tuple[bytes, str]:
    """解码图片数据 URI 为字节与安全媒体类型，无效时返回空。

    Args: value。
    """
    if not isinstance(value, str) or not value.startswith("data:"):
        return (b"", "")
    head, _, payload = value.partition(",")
    media = head[len("data:") :].split(";", 1)[0].strip() or "image/jpeg"
    if not is_safe_figure_media_type(media):
        return (b"", "")
    try:
        return (base64.b64decode(payload, validate=True), media)
    except (ValueError, binascii.Error):
        return (b"", "")


_FigureMeta = tuple[
    Literal["image", "table"],
    int | None,
    str,
    tuple[int, int, int, int] | None,
]


def _figure_meta(
    items: list[object], page_offset: int = 0
) -> dict[str, _FigureMeta]:
    """汇总版面条目中各图片的类型、页码、图注与版面框。

    Args: items, page_offset。
    """
    made: dict[str, _FigureMeta] = {}
    for item in items:
        one = _mapping(item)
        kind = one.get("type")
        if kind not in ("image", "chart", "table"):
            continue
        ref = _ref_of(one)
        if not ref:
            continue
        is_table = kind == "table"
        made[ref] = (
            "table" if is_table else "image",
            _page_of(one, page_offset),
            _joined(one, "table_caption") if is_table else _image_caption(one),
            _bbox_of(one),
        )
    return made


def _bbox_of(item: dict[str, Any]) -> tuple[int, int, int, int] | None:
    """提取四元整数版面框，缺失或无效时返回空。

    Args: item。
    """
    raw = item.get("bbox")
    if not isinstance(raw, list):
        return None
    box = cast(list[object], raw)
    if len(box) != _BBOX_LENGTH or not all(isinstance(one, int) for one in box):
        return None
    numbers = cast(list[int], box)
    return (numbers[0], numbers[1], numbers[2], numbers[3])


def _first_result(payload: dict[str, Any]) -> dict[str, Any]:
    """提取回包中的首份文件解析结果。

    Args: payload。
    """
    results = payload.get("results")
    if not isinstance(results, dict) or not results:
        return {}
    return _mapping(next(iter(cast(dict[str, object], results).values())))


def _items_of(payload: dict[str, Any]) -> list[object]:
    """提取并校验回包中的版面条目清单。

    Args: payload。
    """
    results = payload.get("results")
    if not isinstance(results, dict) or not results:
        raise ExternalParseFailed("MinerU 没有回任何解析结果")
    files = cast(dict[str, object], results)
    first = _mapping(next(iter(files.values())))
    raw: object = first.get("content_list")
    if isinstance(raw, str):
        try:
            raw = cast(object, json.loads(raw))
        except ValueError as error:
            raise ExternalParseFailed("MinerU 回的版面清单解不开") from error
    if not isinstance(raw, list):
        raise ExternalParseFailed(
            "MinerU 这次没给版面清单；调用时要带 return_content_list=true"
        )
    return cast(list[object], raw)


def _build_document(
    filename: str, blocks: tuple[Block, ...], figures: tuple[Figure, ...]
) -> ParsedDocument:
    """校验非空并组装统一的解析文档结构。

    Args: filename, blocks, figures。
    """
    if not blocks:
        raise ExternalParseFailed(
            "MinerU 解出来是空的：这份原件可能是空白页或整页图片"
        )
    heading = next((one.text for one in blocks if one.kind == "heading"), "")
    return ParsedDocument(
        title=heading or filename,
        blocks=blocks,
        is_truncated=len(blocks) >= _MAX_BLOCKS,
        figures=figures,
    )


def document_of(filename: str, payload: dict[str, Any]) -> ParsedDocument:
    """将外部解析回包转换为统一文档结构。

    Args: filename, payload。
    """
    items = _items_of(payload)
    return _build_document(
        filename, blocks_of(items), _figures_of(_first_result(payload), items)
    )


def _is_pdf(raw: RawItem) -> bool:
    """判断待解析原件是否为 PDF 文件。Args: raw。"""
    return raw.media_type == "application/pdf" or raw.filename.lower().endswith(
        ".pdf"
    )


def _reason(body: dict[str, Any]) -> str:
    """提取回包中的可读失败原因。

    Args: body。
    """
    for key in ("error", "message"):
        one = body.get(key)
        if isinstance(one, str) and one.strip():
            return one.strip()
    return ""


def _body_of(response: httpx.Response) -> dict[str, Any]:
    """解析响应内容并在失败状态时抛出外部解析异常。

    Args: response。
    """
    try:
        given = _mapping(cast(object, response.json()))
    except ValueError:
        given = {}
    if response.status_code >= httpx.codes.BAD_REQUEST:
        raise ExternalParseFailed(
            _reason(given) or f"MinerU 回了 HTTP {response.status_code}"
        )
    return given


@dataclass(frozen=True)
class MineruBackend:
    """基于 MinerU 服务的外部文档解析后端。"""

    base_url: str
    lang: str = "ch"
    formula_enabled: bool = True
    table_enabled: bool = True
    name: str = MINERU_KIND
    # 仅接收 PDF 与图片后缀
    suffixes: tuple[str, ...] = (".pdf", ".png", ".jpg", ".jpeg")
    media_types: tuple[str, ...] = (
        "application/pdf",
        "image/png",
        "image/jpeg",
    )
    api_key: SecretStr | None = field(default=None, repr=False)
    page_window: int = _PAGE_WINDOW

    async def parse_remote(
        self, raw: RawItem, timeout_s: float
    ) -> ParsedDocument:
        """提交远端解析任务并等待返回统一文档结构。

        Args: raw, timeout_s。
        """
        deadline_s = time.monotonic() + timeout_s
        page_count = (
            await asyncio.to_thread(pdf_page_count, raw.content)
            if _is_pdf(raw) and self.page_window > 0
            else None
        )
        try:
            async with self._client() as client:
                if page_count is not None and page_count > self.page_window:
                    return await self._parse_windowed(
                        client, raw, page_count, deadline_s
                    )
                payload = await self._run_task(client, raw, deadline_s)
        except httpx.HTTPError as error:
            raise ExternalParseFailed(f"连不上 MinerU：{error}") from error
        return document_of(raw.filename, payload)

    async def _parse_windowed(
        self,
        client: httpx.AsyncClient,
        raw: RawItem,
        page_count: int,
        deadline_s: float,
    ) -> ParsedDocument:
        """按页数窗口分段解析大 PDF 并合并块序列与图片资源。

        Args: client, raw, page_count, deadline_s。
        """
        walk = _Walk()
        figures: list[Figure] = []
        for start_page in range(0, page_count, self.page_window):
            if len(walk.blocks) >= _MAX_BLOCKS:
                break
            end_page = min(start_page + self.page_window - 1, page_count - 1)
            payload = await self._run_task(
                client, raw, deadline_s, (start_page, end_page)
            )
            items = _items_of(payload)
            offset = _page_offset(items, start_page)
            prefix = f"p{start_page + 1}_"
            walk.ref_prefix = prefix
            _append_items(walk, items, offset)
            figures.extend(
                _figures_of(_first_result(payload), items, offset, prefix)
            )
        return _build_document(raw.filename, tuple(walk.blocks), tuple(figures))

    async def _run_task(
        self,
        client: httpx.AsyncClient,
        raw: RawItem,
        deadline_s: float,
        page_range: tuple[int, int] | None = None,
    ) -> dict[str, Any]:
        """执行单次提交、轮询与结果拉取。

        Args: client, raw, deadline_s, page_range。
        """
        if time.monotonic() >= deadline_s:
            raise ExternalParseFailed("MinerU 没在限时内解完这份原件")
        task = await self._submitted(client, raw, page_range)
        await self._settled(client, task, deadline_s)
        return await self._fetched(client, task)

    def _client(self) -> httpx.AsyncClient:
        """创建单次解析使用的异步 HTTP 客户端。"""
        headers = None
        if self.api_key is not None:
            headers = {
                "Authorization": f"Bearer {self.api_key.get_secret_value()}"
            }
        endpoint = httpx.URL(self.base_url)
        return httpx.AsyncClient(
            base_url=endpoint.copy_with(query=None),
            params=endpoint.params,
            headers=headers,
            follow_redirects=False,
            timeout=httpx.Timeout(
                _REQUEST_TIMEOUT_S, connect=_CONNECT_TIMEOUT_S
            ),
        )

    def _form(
        self, page_range: tuple[int, int] | None = None
    ) -> dict[str, str]:
        """构造解析任务提交参数。Args: page_range。"""
        fields = {
            "backend": _PIPELINE,
            "lang_list": self.lang,
            "return_content_list": "true",
            "return_md": "false",
            "return_images": "true",
            "formula_enable": str(self.formula_enabled).lower(),
            "table_enable": str(self.table_enabled).lower(),
        }
        if page_range is not None:
            fields["start_page_id"] = str(page_range[0])
            fields["end_page_id"] = str(page_range[1])
        return fields

    async def _submitted(
        self,
        client: httpx.AsyncClient,
        raw: RawItem,
        page_range: tuple[int, int] | None = None,
    ) -> str:
        """提交解析任务并返回任务标识。

        Args: client, raw, page_range。
        """
        media = raw.media_type or "application/octet-stream"
        body = _body_of(
            await client.post(
                "/tasks",
                data=self._form(page_range),
                files={"files": (raw.filename, raw.content, media)},
            )
        )
        task = body.get("task_id")
        if not isinstance(task, str) or not task:
            raise ExternalParseFailed("MinerU 没有回任务号")
        return task

    async def _settled(
        self, client: httpx.AsyncClient, task: str, deadline_s: float
    ) -> None:
        """轮询任务直至完成、失败或超时。

        Args: client, task, deadline_s。
        """
        while True:
            body = _body_of(await client.get(f"/tasks/{task}"))
            status = str(body.get("status") or "")
            if status == _DONE:
                return
            if status in _FAILED_STATUSES:
                raise ExternalParseFailed(_reason(body) or "MinerU 这次没解成")
            if time.monotonic() >= deadline_s:
                raise ExternalParseFailed("MinerU 没在限时内解完这份原件")
            await asyncio.sleep(_POLL_INTERVAL_S)

    async def _fetched(
        self, client: httpx.AsyncClient, task: str
    ) -> dict[str, Any]:
        """获取已完成任务的解析结果。

        Args: client, task。
        """
        return _body_of(await client.get(f"/tasks/{task}/result"))
