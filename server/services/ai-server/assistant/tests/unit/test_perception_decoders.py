"""验证输入解码器注册表、格式白名单与图片真实类型校验契约。"""

import base64
from dataclasses import dataclass

import pytest

from ai_assistant.apps.chat.services.perception import (
    AsImage,
    AsText,
    Decoded,
    InputDecoder,
    UnsupportedInput,
    accepted_suffixes,
    decode,
    decoder_for,
)
from ai_assistant.apps.chat.services.perception.decoders.image import (
    ImageDecoder,
    check_data_uri,
)
from ai_assistant.settings import MAX_IMAGE_CHARS

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32  # PNG 测试样本字节
JPEG = b"\xff\xd8\xff\xe0" + b"0" * 32  # JPEG 测试样本字节
WEBP = b"RIFF" + b"0000" + b"WEBP" + b"0" * 32  # WebP 测试样本字节
# SVG 测试样本字节
SVG = b'<svg xmlns="http://www.w3.org/2000/svg"><script>x()</script></svg>'


def _uri(raw: bytes, declared: str = "image/png") -> str:
    """构造用于测试的图片 data URI。

    Args: raw, declared。
    """
    return f"data:{declared};base64,{base64.b64encode(raw).decode('ascii')}"


@dataclass(frozen=True)
class _FakeDecoder:
    """用于验证可扩展注册机制的测试解码器。"""

    @property
    def name(self) -> str:
        """返回测试解码器名称。"""
        return "fake"

    @property
    def suffixes(self) -> tuple[str, ...]:
        """返回测试解码器支持的文件后缀。"""
        return (".zzz",)

    @property
    def media_types(self) -> tuple[str, ...]:
        """返回测试解码器支持的媒体类型。"""
        return ()

    def decode(self, raw: bytes, _filename: str) -> Decoded:
        """将原始字节解码为测试文本结果。

        Args: raw, _filename。
        """
        return AsText(text=raw.decode(), is_truncated=False, summary="假的")


def test_a_new_format_needs_no_change_to_any_function_body() -> None:
    """验证注册新解码器即可支持新格式而无需改动调用逻辑。"""
    decoders: tuple[InputDecoder, ...] = (_FakeDecoder(),)
    got = decode("说明.zzz", "内容".encode(), decoders)
    assert isinstance(got, AsText)
    assert got.text == "内容"


def test_the_accept_list_comes_from_the_registry() -> None:
    """验证允许上传的后缀列表来自解码器注册表并排除未注册格式。"""
    listed = accepted_suffixes()
    assert ".csv" in listed
    assert ".png" in listed
    assert ".svg" not in listed


def test_an_unknown_suffix_says_what_is_accepted() -> None:
    """验证遇到未知后缀时拒绝并提示支持的文件类型。"""
    with pytest.raises(UnsupportedInput, match="认不出"):
        decoder_for("手册.pdf")


def test_a_csv_still_reads_as_a_pipe_table() -> None:
    """验证 CSV 文件经注册表解码后仍输出管道符表格与行列摘要。"""
    got = decode("点表.csv", b"code,name\na,b\n")
    assert isinstance(got, AsText)
    assert got.text.splitlines()[0] == "code | name"
    assert got.summary == "2 列 × 1 行"


@pytest.mark.parametrize(
    ("raw", "media_type"),
    [(PNG, "image/png"), (JPEG, "image/jpeg"), (WEBP, "image/webp")],
)
def test_the_three_accepted_images_come_through(
    raw: bytes, media_type: str
) -> None:
    """验证三种白名单图片按实际内容识别并返回对应媒体类型。

    Args: raw, media_type。
    """
    got = ImageDecoder().decode(raw, "现场.png")
    assert isinstance(got, AsImage)
    assert got.media_type == media_type


def test_an_svg_is_refused_and_says_why() -> None:
    """验证拒绝 SVG 输入并在错误提示中说明原因。"""
    with pytest.raises(UnsupportedInput, match="SVG"):
        ImageDecoder().decode(SVG, "图标.svg")


def test_renaming_an_svg_to_png_does_not_get_it_through() -> None:
    """验证伪造图片后缀的 SVG 内容仍会被拒绝。"""
    with pytest.raises(UnsupportedInput, match="SVG"):
        ImageDecoder().decode(SVG, "photo.png")


def test_an_oversized_image_says_how_much_over() -> None:
    """验证超过大小上限的图片被拒绝并提示具体大小信息。"""
    huge = b"\x89PNG\r\n\x1a\n" + b"0" * MAX_IMAGE_CHARS
    with pytest.raises(UnsupportedInput, match="KB"):
        ImageDecoder().decode(huge, "现场.png")


def test_a_data_uri_is_judged_by_its_bytes_not_its_declared_type() -> None:
    """验证 data URI 校验依据真实内容而非声明的媒体类型。"""
    with pytest.raises(UnsupportedInput, match="SVG"):
        check_data_uri(_uri(SVG, "image/png"), "第 1 张图")


def test_a_data_uri_that_is_not_base64_is_refused() -> None:
    """验证非 base64 data URI 字符串会被拒绝。"""
    with pytest.raises(UnsupportedInput, match="data URI"):
        check_data_uri("https://example.com/a.png", "第 1 张图")


def test_a_good_data_uri_reports_its_real_media_type() -> None:
    """验证合法图片 data URI 返回真实识别出的媒体类型。"""
    assert check_data_uri(_uri(JPEG), "第 1 张图") == "image/jpeg"
