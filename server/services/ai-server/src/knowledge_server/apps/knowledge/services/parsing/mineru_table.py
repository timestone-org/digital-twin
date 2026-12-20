"""将外部解析返回的表格片段提取为二维单元格文本列表。"""

from html.parser import HTMLParser

from knowledge_server.apps.knowledge.services.parsing.structure import cell_text

_MAX_COLSPAN = 50  # 单单元格允许跨越的最大列数


def table_rows(html: str) -> list[list[str]]:
    """将表格片段解析为行单元格列表。

    Args: html。
    """
    walk = _TableWalk()
    walk.feed(html)
    walk.close()
    return walk.rows


class _TableWalk(HTMLParser):
    """提取表格行列文本并忽略脚本与无关标签。"""

    def __init__(self) -> None:
        """初始化表格遍历状态。"""
        super().__init__(convert_charrefs=True)
        self.rows: list[list[str]] = []
        self._cells: list[str] = []
        self._buffer: list[str] = []
        self._in_cell = False
        self._span = 1

    def handle_starttag(
        self, tag: str, attrs: list[tuple[str, str | None]]
    ) -> None:
        """记录表格行与单元格起始状态。Args: tag, attrs。"""
        if tag == "tr":
            self._cells = []
        elif tag in ("td", "th"):
            self._in_cell = True
            self._buffer = []
            span = (dict(attrs).get("colspan") or "").strip()
            self._span = min(int(span), _MAX_COLSPAN) if span.isdigit() else 1
            self._span = max(1, self._span)

    def handle_endtag(self, tag: str) -> None:
        """在单元格或行结束时记录规范化文本。Args: tag。"""
        if tag in ("td", "th") and self._in_cell:
            self._in_cell = False
            text = cell_text("".join(self._buffer))
            self._cells.extend([text] * self._span)
        elif tag == "tr" and self._cells:
            self.rows.append(self._cells)
            self._cells = []

    def handle_data(self, data: str) -> None:
        """收集当前单元格内的文本片段。Args: data。"""
        if self._in_cell:
            self._buffer.append(data)
