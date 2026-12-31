"""验证原件媒体类型映射与可内联预览白名单契约。"""

from knowledge_server.apps.knowledge.services.media_types import (
    FALLBACK_MEDIA_TYPE,
    is_inline_safe,
    media_type_of,
)
from knowledge_server.apps.knowledge.services.parsing import (
    PARSERS,
    MineruBackend,
    accepted_suffixes,
)


def test_every_accepted_suffix_has_a_media_type() -> None:
    """验证全部受支持后缀均有对应的媒体类型映射。"""
    external = (MineruBackend(base_url="http://mineru"),)
    for suffix in accepted_suffixes(external, PARSERS):
        assert media_type_of(suffix) != FALLBACK_MEDIA_TYPE, suffix


def test_an_unknown_suffix_falls_back_instead_of_guessing() -> None:
    """验证未知后缀回退至兜底媒体类型。"""
    assert media_type_of(".zip") == FALLBACK_MEDIA_TYPE
    assert media_type_of("") == FALLBACK_MEDIA_TYPE


def test_the_suffix_is_matched_case_insensitively() -> None:
    """验证后缀匹配不区分大小写。"""
    assert media_type_of(".PDF") == "application/pdf"


def test_html_is_never_inline() -> None:
    """验证 HTML 文档不在内联预览白名单内。"""
    assert not is_inline_safe(media_type_of(".html"))
    assert not is_inline_safe(media_type_of(".htm"))


def test_office_formats_are_never_inline() -> None:
    """验证 Office 文档格式不在内联预览白名单内。"""
    for suffix in (".docx", ".xlsx", ".xlsm", ".pptx"):
        assert not is_inline_safe(media_type_of(suffix)), suffix


def test_pdf_text_and_images_are_inline() -> None:
    """验证 PDF、文本与图片格式允许内联预览。"""
    for suffix in (".pdf", ".png", ".jpg", ".jpeg", ".txt", ".md", ".json"):
        assert is_inline_safe(media_type_of(suffix)), suffix


def test_a_charset_parameter_does_not_break_the_whitelist() -> None:
    """验证带字符集参数与大写形式仍可命中内联白名单。"""
    assert is_inline_safe("text/plain; charset=utf-8")
    assert is_inline_safe("TEXT/PLAIN")
