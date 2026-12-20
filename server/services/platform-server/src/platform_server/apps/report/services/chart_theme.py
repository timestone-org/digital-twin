"""报告图表与表格的统一配色与尺寸定义。"""

SERIES_COLORS = (  # 图表序列循环色板
    "35618D",
    "25847D",
    "B77936",
    "805EA0",
    "B5485A",
    "4F8FBF",
    "7A8B3D",
    "8C6D5A",
)
CHART_HEIGHT_EMU = 2_800_000  # 图表默认高度（EMU）
AXIS_TEXT_COLOR = "595959"  # 坐标轴文字颜色
GRID_COLOR = "D9D9D9"  # 网格线颜色
TABLE_BORDER_COLOR = "D9D9D9"  # 表格边框颜色
TABLE_HEAD_COLOR = "E8EEF4"  # 表头背景色
TABLE_ZEBRA_COLOR = "F7F9FB"  # 表格隔行背景色


def series_color(index: int) -> str:
    """按序号循环取色。Args: index。"""
    return SERIES_COLORS[index % len(SERIES_COLORS)]
