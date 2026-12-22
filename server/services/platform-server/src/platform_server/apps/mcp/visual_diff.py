"""纯标准库 PNG 解码与确定性像素视觉回归对比辅助模块（DT-16）。"""

from __future__ import annotations

import hashlib
import struct
import zlib
from dataclasses import dataclass

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"  # PNG 文件魔数前缀
_IHDR_SIZE = 13  # PNG IHDR 块固定字节长度
_SUPPORTED_BIT_DEPTH = 8  # 支持解码的像素位深
_FILTER_NONE = 0  # PNG 无滤波类型
_FILTER_SUB = 1  # PNG Sub 滤波类型
_FILTER_UP = 2  # PNG Up 滤波类型
_FILTER_AVERAGE = 3  # PNG Average 滤波类型
_FILTER_PAETH = 4  # PNG Paeth 滤波类型
_COLOR_CHANNELS: dict[int, int] = {  # PNG 色彩类型对应每像素通道数
    0: 1,
    2: 3,
    4: 2,
    6: 4,
}


@dataclass(frozen=True)
class VisualDiffSummary:
    """描述两张截图在像素级或字节级的视觉回归差异统计。"""

    width: int
    height: int
    other_width: int
    other_height: int
    total_pixels: int
    diff_pixels: int
    diff_ratio: float
    is_identical: bool
    base_sha256: str
    target_sha256: str
    is_dimension_mismatch: bool

    def to_dict(self) -> dict[str, object]:
        """将视觉回归统计序列化为 JSON 字典。"""
        return {
            "width": self.width,
            "height": self.height,
            "other_width": self.other_width,
            "other_height": self.other_height,
            "total_pixels": self.total_pixels,
            "diff_pixels": self.diff_pixels,
            "diff_ratio": round(self.diff_ratio, 6),
            "is_identical": self.is_identical,
            "base_sha256": self.base_sha256,
            "target_sha256": self.target_sha256,
            "is_dimension_mismatch": self.is_dimension_mismatch,
        }


def _paeth(left: int, upper: int, upper_left: int) -> int:
    """计算 PNG Paeth 滤波预测值。Args: left, upper, upper_left。"""
    estimate = left + upper - upper_left
    dist_left = abs(estimate - left)
    dist_upper = abs(estimate - upper)
    dist_diag = abs(estimate - upper_left)
    if dist_left <= dist_upper and dist_left <= dist_diag:
        return left
    if dist_upper <= dist_diag:
        return upper
    return upper_left


def _unfilter_byte(
    filter_type: int,
    raw_byte: int,
    left: int,
    upper: int,
    upper_left: int,
) -> int:
    """按 PNG 滤波类型还原单个字节。

    Args: filter_type, raw_byte, left, upper, upper_left。
    """
    if filter_type == _FILTER_NONE:
        return raw_byte
    if filter_type == _FILTER_SUB:
        return (raw_byte + left) & 0xFF
    if filter_type == _FILTER_UP:
        return (raw_byte + upper) & 0xFF
    if filter_type == _FILTER_AVERAGE:
        return (raw_byte + ((left + upper) >> 1)) & 0xFF
    if filter_type == _FILTER_PAETH:
        return (raw_byte + _paeth(left, upper, upper_left)) & 0xFF
    raise ValueError(f"不支持的 PNG 滤波类型 {filter_type}")


def _unfilter_scanline(
    filter_type: int,
    raw_row: bytes,
    prev_row: bytes,
    bpp: int,
) -> bytes:
    """对单条 PNG 扫描行执行反滤波还原像素字节。

    Args: filter_type, raw_row, prev_row, bpp。
    """
    length = len(raw_row)
    out = bytearray(length)
    for byte_index in range(length):
        left = out[byte_index - bpp] if byte_index >= bpp else 0
        upper = prev_row[byte_index]
        upper_left = prev_row[byte_index - bpp] if byte_index >= bpp else 0
        out[byte_index] = _unfilter_byte(
            filter_type, raw_row[byte_index], left, upper, upper_left
        )
    return bytes(out)


def decode_png_pixels(png_bytes: bytes) -> tuple[int, int, int, bytes] | None:
    """解码 8-bit 非交错 PNG 为 `(width, height, channels, raw_pixels)`。

    Args: png_bytes。
    """
    if not png_bytes.startswith(_PNG_SIGNATURE):
        return None
    offset = len(_PNG_SIGNATURE)
    width = height = bit_depth = color_type = interlace = 0
    idat_chunks: list[bytes] = []
    while offset + 8 <= len(png_bytes):
        chunk_len, chunk_type = struct.unpack(
            ">I4s", png_bytes[offset : offset + 8]
        )
        data_start = offset + 8
        data_end = data_start + chunk_len
        if data_end + 4 > len(png_bytes):
            return None
        chunk_data = png_bytes[data_start:data_end]
        if chunk_type == b"IHDR" and len(chunk_data) == _IHDR_SIZE:
            width, height, bit_depth, color_type, _, _, interlace = (
                struct.unpack(">IIBBBBB", chunk_data)
            )
        elif chunk_type == b"IDAT":
            idat_chunks.append(chunk_data)
        elif chunk_type == b"IEND":
            break
        offset = data_end + 4
    channels = _COLOR_CHANNELS.get(color_type)
    if (
        width <= 0
        or height <= 0
        or bit_depth != _SUPPORTED_BIT_DEPTH
        or interlace != 0
        or channels is None
    ):
        return None
    stride = width * channels
    raw = zlib.decompress(b"".join(idat_chunks))
    if len(raw) != height * (stride + 1):
        return None
    prev = bytes(stride)
    pixels = bytearray()
    cursor = 0
    for _ in range(height):
        ftype = raw[cursor]
        row = _unfilter_scanline(
            ftype, raw[cursor + 1 : cursor + 1 + stride], prev, channels
        )
        pixels.extend(row)
        prev = row
        cursor += 1 + stride
    return width, height, channels, bytes(pixels)


def compare_png_images(
    base_png: bytes, target_png: bytes, *, channel_tolerance: int = 2
) -> VisualDiffSummary:
    """计算两张 PNG 截图的精确像素变化数与比例，维度不同时显式标记。

    Args: base_png, target_png, channel_tolerance。
    """
    base_sha = hashlib.sha256(base_png).hexdigest()
    target_sha = hashlib.sha256(target_png).hexdigest()
    base_dec = decode_png_pixels(base_png)
    target_dec = decode_png_pixels(target_png)
    if base_dec is None or target_dec is None:
        is_same = base_sha == target_sha
        return VisualDiffSummary(
            width=0,
            height=0,
            other_width=0,
            other_height=0,
            total_pixels=0,
            diff_pixels=0 if is_same else 1,
            diff_ratio=0.0 if is_same else 1.0,
            is_identical=is_same,
            base_sha256=base_sha,
            target_sha256=target_sha,
            is_dimension_mismatch=False,
        )
    bw, bh, bch, bpixels = base_dec
    tw, th, tch, tpixels = target_dec
    total = bw * bh
    if (bw, bh, bch) != (tw, th, tch):
        return VisualDiffSummary(
            width=bw,
            height=bh,
            other_width=tw,
            other_height=th,
            total_pixels=total,
            diff_pixels=total,
            diff_ratio=1.0,
            is_identical=False,
            base_sha256=base_sha,
            target_sha256=target_sha,
            is_dimension_mismatch=True,
        )
    if bpixels == tpixels:
        return VisualDiffSummary(
            width=bw,
            height=bh,
            other_width=tw,
            other_height=th,
            total_pixels=total,
            diff_pixels=0,
            diff_ratio=0.0,
            is_identical=True,
            base_sha256=base_sha,
            target_sha256=target_sha,
            is_dimension_mismatch=False,
        )
    diff_pixels = _count_diff_pixels(bpixels, tpixels, bch, channel_tolerance)
    return VisualDiffSummary(
        width=bw,
        height=bh,
        other_width=tw,
        other_height=th,
        total_pixels=total,
        diff_pixels=diff_pixels,
        diff_ratio=(diff_pixels / total) if total > 0 else 0.0,
        is_identical=diff_pixels == 0,
        base_sha256=base_sha,
        target_sha256=target_sha,
        is_dimension_mismatch=False,
    )


def _count_diff_pixels(
    left: bytes, right: bytes, channels: int, tolerance: int
) -> int:
    """按通道容差统计两张同尺寸像素缓冲中的差异像素数。

    Args: left, right, channels, tolerance。
    """
    diff = 0
    for offset in range(0, len(left), channels):
        for channel_index in range(channels):
            if (
                abs(
                    left[offset + channel_index] - right[offset + channel_index]
                )
                > tolerance
            ):
                diff += 1
                break
    return diff
