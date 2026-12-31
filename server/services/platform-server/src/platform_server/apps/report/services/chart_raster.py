"""将图表数据渲染为 PNG 位图。"""

import io
from collections.abc import Sequence
from math import ceil, isnan
from typing import Protocol, cast

from matplotlib import font_manager
from matplotlib.backends.backend_agg import FigureCanvasAgg
from matplotlib.figure import Figure
from matplotlib.font_manager import FontProperties
from matplotlib.text import Text

from platform_server.apps.report.schemas.preview import NodeValue
from platform_server.apps.report.services.aggregation import decimal_value
from platform_server.apps.report.services.chart_ooxml import has_legend
from platform_server.apps.report.services.chart_theme import series_color


class FontFinder(Protocol):
    """字体查找接口协议。"""

    def findfont(self, prop: FontProperties, **options: object) -> str:
        """查找匹配字体文件路径。Args: prop, options。"""
        ...


class FontFile(Protocol):
    """字体文件设置接口协议。"""

    def set_file(self, filename: str) -> None:
        """指定字体文件路径。Args: filename。"""
        ...


class Canvas(Protocol):
    """PNG 输出画布接口协议。"""

    def print_png(self, output: io.BytesIO) -> None:
        """将画布输出为 PNG 字节流。Args: output。"""
        ...


class Axes(Protocol):
    """图表坐标轴绘图接口协议。"""

    def bar(
        self,
        positions: Sequence[float],
        values: Sequence[float],
        *,
        label: str,
        width: float,
        color: str,
    ) -> object:
        """绘制柱状序列。Args: positions, values, label, width, color。"""
        ...

    def plot(
        self,
        positions: Sequence[float],
        values: Sequence[float],
        *,
        label: str,
        color: str,
    ) -> object:
        """绘制折线序列。Args: positions, values, label, color。"""
        ...

    def pie(
        self,
        values: Sequence[float],
        *,
        labels: Sequence[str],
        colors: Sequence[str],
        autopct: str,
        textprops: dict[str, FontProperties],
    ) -> object:
        """绘制饼图序列。Args: values, labels, colors, autopct, textprops。"""
        ...

    def legend(self, *, prop: FontProperties) -> object:
        """绘制图例。Args: prop。"""
        ...

    def set_xticks(
        self, ticks: Sequence[float], labels: Sequence[str]
    ) -> object:
        """设置横轴刻度与标签。Args: ticks, labels。"""
        ...

    def get_xticklabels(self) -> list[Text]:
        """获取横轴刻度文本列表。"""
        ...

    def get_yticklabels(self) -> list[Text]:
        """获取纵轴刻度文本列表。"""
        ...


def render_chart(node: NodeValue, *, width_cm: float = 14.64) -> bytes:
    """生成中文 PNG 图表。Args: node, width_cm。"""
    font = FontProperties(
        family=[
            "Noto Sans CJK SC",
            "Noto Sans CJK JP",
            "Arial Unicode MS",
            "SimHei",
        ]
    )
    filename = cast(FontFinder, font_manager).findfont(
        font, fallback_to_default=False
    )
    cast(FontFile, font).set_file(filename)
    width_in = max(4.5, min(14.0, width_cm / 2.54))
    height_in = max(2.8, min(5.0, 7.78 / 2.54))
    figure = Figure(figsize=(width_in, height_in), dpi=180)
    axes = cast(Axes, figure.subplots())
    if not node.categories or not node.series:
        raise ValueError("图表没有有效数据")
    _draw_series(axes, node, font)
    if has_legend(node) and node.kind != "pie":
        axes.legend(prop=font)
    for label in (*axes.get_xticklabels(), *axes.get_yticklabels()):
        label.set_fontproperties(font)
    figure.autofmt_xdate()
    figure.tight_layout()
    output = io.BytesIO()
    cast(Canvas, FigureCanvasAgg(figure)).print_png(output)
    figure.clear()
    return output.getvalue()


def _draw_series(axes: Axes, node: NodeValue, font: FontProperties) -> None:
    """按图表类型在坐标轴上绘制全部序列。Args: axes, node, font。"""
    ticks = [float(index) for index in range(len(node.categories))]
    if node.kind == "pie":
        values = [_number(value) for value in node.series[0].values]
        kept = [
            (label, value, f"#{series_color(index)}")
            for index, (label, value) in enumerate(
                zip(node.categories, values, strict=True)
            )
            if not isnan(value) and value > 0
        ]
        if not kept:
            raise ValueError("饼图没有大于 0 的有效数据")
        axes.pie(
            [value for _, value, _ in kept],
            labels=[label for label, _, _ in kept],
            colors=[color for _, _, color in kept],
            autopct="%1.1f%%",
            textprops={"fontproperties": font},
        )
        return
    width = 0.8 / max(1, len(node.series))
    for index, series in enumerate(node.series):
        numbers = [_number(value) for value in series.values]
        color = f"#{series_color(index)}"
        if node.kind == "bar":
            positions = [tick - 0.4 + width * (index + 0.5) for tick in ticks]
            axes.bar(
                positions, numbers, label=series.name, width=width, color=color
            )
        else:
            axes.plot(ticks, numbers, label=series.name, color=color)
    step = max(1, ceil(len(node.categories) / 8))
    axes.set_xticks(ticks[::step], node.categories[::step])


def _number(value: str | None) -> float:
    """将数值文本转为浮点数，缺失返回 NaN。Args: value。"""
    number = decimal_value(value)
    return float(number) if number is not None else float("nan")
