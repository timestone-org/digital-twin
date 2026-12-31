"""验证报告图表配色与高度在后端导出与编辑器间一致。"""

import re
from pathlib import Path

from platform_server.apps.report.services.chart_theme import (
    AXIS_TEXT_COLOR,
    CHART_HEIGHT_EMU,
    GRID_COLOR,
    SERIES_COLORS,
    TABLE_BORDER_COLOR,
    TABLE_HEAD_COLOR,
    TABLE_ZEBRA_COLOR,
)

ROOT = Path(__file__).resolve().parents[5]  # 仓库根目录
THEME = (  # 编辑器图表主题源码
    ROOT / "web/app/src/features/reports/scripts/reportChartTheme.ts"
).read_text(encoding="utf-8")
EMU_PER_CM = 360_000  # 每厘米对应的度量单位数


def _block(name: str) -> str:
    """提取主题源码中指定常量的集合文本。Args: name。"""
    found = re.search(rf"{name}\s*=\s*([\[{{][^\]}}]*[\]}}])", THEME)
    assert found, name
    return found.group(1)


def test_series_palette_matches_word():
    """验证图表系列色板与文档导出配置一致。"""
    colors = re.findall(r"#([0-9A-Fa-f]{6})", _block("REPORT_SERIES_COLORS"))
    assert [color.upper() for color in colors] == list(SERIES_COLORS)


def test_print_colors_match_word_axis_and_grid():
    """验证坐标轴与网格打印配色与文档导出配置一致。"""
    block = _block("REPORT_PRINT_COLORS")
    assert f"#{AXIS_TEXT_COLOR}".lower() in block.lower()
    assert f"#{GRID_COLOR}".lower() in block.lower()


def test_chart_height_matches_word():
    """验证图表高度与文档导出配置一致。"""
    found = re.search(r"REPORT_CHART_HEIGHT_CM\s*=\s*([\d.]+)", THEME)
    assert found
    assert round(CHART_HEIGHT_EMU / EMU_PER_CM, 2) == float(found.group(1))


def test_table_colors_match_word():
    """验证表格边框、表头及斑马纹配色与文档导出配置一致。"""
    block = _block("REPORT_TABLE_COLORS").upper()
    for color in (TABLE_BORDER_COLOR, TABLE_HEAD_COLOR, TABLE_ZEBRA_COLOR):
        assert f"#{color}" in block
