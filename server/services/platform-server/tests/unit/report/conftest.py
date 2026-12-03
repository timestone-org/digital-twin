"""报告位图测试使用的隔离 Matplotlib 字体目录。"""

from copy import copy
from dataclasses import replace
from pathlib import Path

import pytest
from matplotlib import font_manager, get_data_path

from platform_server.apps.report.services import chart_raster

ROOT = Path(__file__).resolve().parents[6]
CJK_FONT = (
    ROOT
    / "web/packages/tokens/src/fonts/harmonyos-sans-sc"
    / "HarmonyOS_Sans_SC_Regular.ttf"
)


@pytest.fixture
def report_font_catalog(
    monkeypatch: pytest.MonkeyPatch,
) -> font_manager.FontManager:
    """只为报告位图保留 Matplotlib 自带的默认字体。Args: monkeypatch。"""
    catalog = copy(font_manager.fontManager)
    catalog.ttflist = []
    catalog.addfont(Path(get_data_path()) / "fonts/ttf/DejaVuSans.ttf")
    monkeypatch.delenv("MPL_IGNORE_SYSTEM_FONTS", raising=False)
    monkeypatch.setattr(chart_raster, "font_manager", catalog)
    return catalog


@pytest.fixture
def report_cjk_font(report_font_catalog: font_manager.FontManager) -> Path:
    """用仓库的简体中文字体渲染位图。Args: report_font_catalog。"""
    report_font_catalog.addfont(CJK_FONT)
    entry = next(
        font
        for font in report_font_catalog.ttflist
        if Path(font.fname) == CJK_FONT
    )
    # 只在隔离目录里给实际字体文件登记测试用的首选族名。
    report_font_catalog.ttflist.append(replace(entry, name="Noto Sans CJK SC"))
    return CJK_FONT
