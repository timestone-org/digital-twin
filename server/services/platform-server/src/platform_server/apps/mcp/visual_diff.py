"""PNG 像素解码与确定性视觉回归对比辅助模块（DT-16）。"""

from __future__ import annotations

import hashlib
import io
from dataclasses import dataclass

import numpy as np
from PIL import Image, UnidentifiedImageError

_PNG_SIGNATURE = b"\x89PNG\r\n\x1a\n"  # PNG 文件魔数前缀
_MODE_CHANNELS: dict[str, int] = {  # 标准像素模式对应通道数
    "L": 1,
    "LA": 2,
    "RGB": 3,
    "RGBA": 4,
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


def decode_png_pixels(png_bytes: bytes) -> tuple[int, int, int, bytes] | None:
    """解码 PNG 字节流为 `(width, height, channels, raw_pixels)`。

    Args: png_bytes。
    """
    if not png_bytes.startswith(_PNG_SIGNATURE):
        return None
    try:
        with Image.open(io.BytesIO(png_bytes)) as opened:
            if opened.format != "PNG":
                return None
            width, height = opened.size
            if width <= 0 or height <= 0:
                return None
            channels = _MODE_CHANNELS.get(opened.mode)
            if channels is None:
                with opened.convert("RGBA") as converted:
                    return width, height, 4, converted.tobytes()
            return width, height, channels, opened.tobytes()
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        SyntaxError,
        EOFError,
        Image.DecompressionBombError,
    ):
        return None


def _identical_hash_summary(png_bytes: bytes, digest: str) -> VisualDiffSummary:
    """为字节哈希完全一致的图像构造零差异视觉统计。Args: png_bytes, digest。"""
    decoded = decode_png_pixels(png_bytes)
    width, height = (decoded[0], decoded[1]) if decoded is not None else (0, 0)
    return VisualDiffSummary(
        width=width,
        height=height,
        other_width=width,
        other_height=height,
        total_pixels=width * height,
        diff_pixels=0,
        diff_ratio=0.0,
        is_identical=True,
        base_sha256=digest,
        target_sha256=digest,
        is_dimension_mismatch=False,
    )


def _compare_decoded(
    base_dec: tuple[int, int, int, bytes],
    target_dec: tuple[int, int, int, bytes],
    base_sha: str,
    target_sha: str,
    channel_tolerance: int,
) -> VisualDiffSummary:
    """对比两张已解码 PNG 的尺寸、通道与像素差异。

    Args: base_dec, target_dec, base_sha, target_sha, channel_tolerance。
    """
    base_width, base_height, base_channels, base_pixels = base_dec
    target_width, target_height, target_channels, target_pixels = target_dec
    total = base_width * base_height
    if (base_width, base_height, base_channels) != (
        target_width,
        target_height,
        target_channels,
    ):
        return VisualDiffSummary(
            width=base_width,
            height=base_height,
            other_width=target_width,
            other_height=target_height,
            total_pixels=total,
            diff_pixels=total,
            diff_ratio=1.0,
            is_identical=False,
            base_sha256=base_sha,
            target_sha256=target_sha,
            is_dimension_mismatch=True,
        )
    diff_pixels = (
        0
        if base_pixels == target_pixels
        else _count_diff_pixels(
            base_pixels, target_pixels, base_channels, channel_tolerance
        )
    )
    return VisualDiffSummary(
        width=base_width,
        height=base_height,
        other_width=target_width,
        other_height=target_height,
        total_pixels=total,
        diff_pixels=diff_pixels,
        diff_ratio=diff_pixels / total,
        is_identical=diff_pixels == 0,
        base_sha256=base_sha,
        target_sha256=target_sha,
        is_dimension_mismatch=False,
    )


def compare_png_images(
    base_png: bytes, target_png: bytes, *, channel_tolerance: int = 2
) -> VisualDiffSummary:
    """计算两张 PNG 截图的精确像素变化数与比例，维度不同时显式标记。

    Args: base_png, target_png, channel_tolerance。
    """
    base_sha = hashlib.sha256(base_png).hexdigest()
    target_sha = hashlib.sha256(target_png).hexdigest()
    if base_sha == target_sha:
        return _identical_hash_summary(base_png, base_sha)
    base_dec = decode_png_pixels(base_png)
    target_dec = decode_png_pixels(target_png)
    if base_dec is None or target_dec is None:
        return VisualDiffSummary(
            width=0,
            height=0,
            other_width=0,
            other_height=0,
            total_pixels=0,
            diff_pixels=1,
            diff_ratio=1.0,
            is_identical=False,
            base_sha256=base_sha,
            target_sha256=target_sha,
            is_dimension_mismatch=False,
        )
    return _compare_decoded(
        base_dec, target_dec, base_sha, target_sha, channel_tolerance
    )


def _count_diff_pixels(
    left: bytes, right: bytes, channels: int, tolerance: int
) -> int:
    """按通道容差统计两张同尺寸像素缓冲中的差异像素数。

    Args: left, right, channels, tolerance。
    """
    left_pixels = np.frombuffer(left, dtype=np.uint8).reshape(-1, channels)
    right_pixels = np.frombuffer(right, dtype=np.uint8).reshape(-1, channels)
    diff_mask = (
        np.abs(left_pixels.astype(np.int16) - right_pixels.astype(np.int16))
        > tolerance
    )
    return int(np.any(diff_mask, axis=1).sum())
