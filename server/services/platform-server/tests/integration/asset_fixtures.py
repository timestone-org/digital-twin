"""提供素材确认测试所需的标准小文件与打包辅助函数。"""

import json
import uuid
from base64 import b64decode
from hashlib import sha256
from pathlib import Path
from struct import pack
from zipfile import ZipFile

PNG = b64decode(  # 最小有效 PNG 样例
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNQitn5"
    "HwAEEgI3SPNXmQAAAABJRU5ErkJggg=="
)
JPEG = b64decode(  # 最小有效 JPEG 样例
    "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAA"
    "AAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAaADAAQAAAABAAAAAQAAAAD/"
    "7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBO"
    "mACZjs+EJ+/8AAEQgAAQABAwEiAAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAAB"
    "AgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicR"
    "QygZGhCCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RV"
    "VldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqio6Slpqeoqaqys7"
    "S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8B"
    "AAMBAQEBAQEBAQEAAAAAAAABAgMEBQYHCAkKC//EALURAAIBAgQEAwQHBQQEAAECdw"
    "ABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJico"
    "KSo1Njc4OTpDREVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJip"
    "KTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uLj5OXm"
    "5+jp6vLz9PX29/j5+v/bAEMAAgICAgICAwICAwUDAwMFBgUFBQUGCAYGBgYGCAoICA"
    "gICAgKCgoKCgoKCgwMDAwMDA4ODg4ODw8PDw8PD//bAEMBAgICBAQEBwQEBxAL"
    "CQsQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEB"
    "AQEP/dAAQAAf/aAAwDAQACEQMRAD8A+U6KKK/uA/ms/9k="
)
# 最小有效 WEBP 样例
WEBP = b64decode("UklGRh4AAABXRUJQVlA4TBEAAAAvAAAAAAdQroo0t/+BiOh/AAA=")
SVG = (  # 最小有效 SVG 样例
    b'<?xml version="1.0"?>\n<!-- fixture -->\n'
    b'<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1">'
    b'<path d="M0 0h1v1H0z" fill="blue"/></svg>'
)


def gltf_bytes(name: str) -> bytes:
    """生成不依赖外部资源的 glTF 模型字节数据。Args: name。"""
    return json.dumps(
        {
            "asset": {"version": "2.0"},
            "scene": 0,
            "scenes": [{"nodes": [0]}],
            "nodes": [{"name": name}],
        },
        separators=(",", ":"),
    ).encode()


def glb_bytes(name: str) -> bytes:
    """生成标准二进制 GLB 模型字节数据。Args: name。"""
    payload = gltf_bytes(name)
    aligned = payload.ljust((len(payload) + 3) & ~3, b" ")
    return (
        pack("<4sIII4s", b"glTF", 2, 20 + len(aligned), len(aligned), b"JSON")
        + aligned
    )


def seed_manifest_record(
    asset_id: uuid.UUID, file: str, payload: bytes, kind: str, content_type: str
) -> dict[str, object]:
    """构建内置素材清单项。

    Args: asset_id, file, payload, kind, content_type。
    """
    return {
        "id": str(asset_id),
        "name": file,
        "kind": kind,
        "content_type": content_type,
        "file": file,
        "size_bytes": len(payload),
        "sha256": sha256(payload).hexdigest(),
    }


def write_seed_pack(
    directory: Path,
    manifest: list[dict[str, object]],
    payloads: dict[str, bytes],
) -> Path:
    """写入内置素材清单与压缩包。Args: directory, manifest, payloads。"""
    (directory / "manifest.json").write_text(
        json.dumps(manifest), encoding="utf-8"
    )
    archive_path = directory / "assets.zip"
    with ZipFile(archive_path, "w") as archive:
        for name, payload in payloads.items():
            archive.writestr(name, payload)
    return archive_path
