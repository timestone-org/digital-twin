"""提供特效插件包归档解包、清单校验与静态安全扫描能力。"""

import hashlib
import io
import json
import posixpath
import re
import stat
import zlib
from dataclasses import dataclass
from typing import Any, NoReturn, cast
from zipfile import ZIP_DEFLATED, ZIP_STORED, BadZipFile, ZipFile, ZipInfo

from pydantic import ValidationError

from platform_server.apps.assets.errors import (
    EffectPluginArchiveInvalid,
    EffectPluginManifestInvalid,
    EffectPluginSecurityRejected,
)
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginManifestIn,
)

MAX_ARCHIVE_BYTES = 5 * 1024 * 1024  # 插件压缩包字节上限
MAX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024  # 解压总字节上限
MAX_FILE_COUNT = 64  # 插件包文件数上限
MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024  # 单文件字节上限
MAX_GLSL_BYTES = 64 * 1024  # GLSL 文件字节上限
MAX_ESM_BYTES = 512 * 1024  # ESM 文件字节上限
_PNG_MAGIC = b"\x89PNG\r\n\x1a\n"  # PNG 文件魔数
_JPEG_MAGIC = b"\xff\xd8\xff"  # JPEG 文件魔数
_WEBP_HEADER_BYTES = 12  # WebP 文件头字节数
_IMAGE_EXT_LABELS: dict[str, str] = {  # 需校验魔数的图片扩展名标签
    ".png": "PNG",
    ".jpg": "JPEG",
    ".jpeg": "JPEG",
    ".webp": "WEBP",
}
_ZIP_READ_CHUNK_BYTES = 64 * 1024  # 压缩包读取分块大小
_ALLOWED_ZIP_METHODS = frozenset({ZIP_STORED, ZIP_DEFLATED})  # 允许压缩方式
# Unicode 转义序列正则
_UNICODE_ESCAPE_RE = re.compile(r"\\u(?:\{[0-9a-fA-F]+\}|[0-9a-fA-F]{4})")

_ALLOWED_EXTENSIONS: dict[str, str] = {  # 允许的扩展名及媒体类型
    ".json": "application/json",
    ".md": "text/markdown; charset=utf-8",
    ".png": "image/png",
    ".webp": "image/webp",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".glsl": "text/plain; charset=utf-8",
    ".vert": "text/plain; charset=utf-8",
    ".frag": "text/plain; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
}

_SHADER_GEOMETRIES = frozenset(  # 支持的着色器几何类型
    {"box", "cylinder", "sphere", "plane", "ring", "torus", "tube", "cone"}
)
_DECLARATIVE_TARGETS = frozenset(  # 支持的声明式模板目标类型
    {"airflow", "thermal", "mechanics", "holoFloor"}
)

_ESM_FORBIDDEN: tuple[tuple[str, re.Pattern[str]], ...] = (  # ESM 禁用模式
    ("禁止动态求值 eval", re.compile(r"\beval\b")),
    ("禁止 Function 构造器", re.compile(r"\bFunction\b")),
    ("禁止访问 window", re.compile(r"\bwindow\b")),
    ("禁止访问 document", re.compile(r"\bdocument\b")),
    ("禁止访问 globalThis", re.compile(r"\bglobalThis\b")),
    ("禁止访问 self 全局对象", re.compile(r"\bself\b")),
    (
        "禁止访问浏览器存储",
        re.compile(r"\b(localStorage|sessionStorage|indexedDB)\b"),
    ),
    ("禁止访问 cookie", re.compile(r"\bcookie\b")),
    (
        "禁止发起网络请求",
        re.compile(
            r"\b(fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon)\b"
        ),
    ),
    ("禁止模块 import", re.compile(r"\bimport\b")),
    (
        "禁止 Worker 线程",
        re.compile(r"\b(Worker|SharedWorker|importScripts)\b"),
    ),
    (
        "禁止原型链逃逸",
        re.compile(
            r"(__proto__|\.\s*constructor\b"
            r"|\[\s*['\"`]constructor['\"`]\s*\]|prototype\s*\[)"
        ),
    ),
)

_GLSL_FORBIDDEN: tuple[tuple[str, re.Pattern[str]], ...] = (  # GLSL 禁用模式
    ("GLSL 禁止使用 while 循环", re.compile(r"\bwhile\s*\(")),
    ("GLSL 禁止使用 do-while 循环", re.compile(r"\bdo\s*\{")),
)


@dataclass(frozen=True)
class ExtractedPluginFile:
    """已校验的插件包单个文件。"""

    path: str
    payload: bytes
    content_type: str
    sha256: str


@dataclass(frozen=True)
class ValidatedPluginBundle:
    """通过全部归档、清单与静态安检的插件包。"""

    manifest: EffectPluginManifestIn
    manifest_payload: dict[str, Any]
    files: tuple[ExtractedPluginFile, ...]
    checksum: str
    package_size_bytes: int
    warnings: tuple[str, ...]


def _normalize_member_path(raw: str) -> str:
    """规范化并校验归档成员路径是否安全。

    Args: raw。
    """
    if "\x00" in raw or "\\" in raw:
        raise EffectPluginArchiveInvalid(f"归档路径包含非法字符：{raw}")
    if raw.startswith(("/", "../")):
        raise EffectPluginArchiveInvalid(f"归档路径禁止绝对或越界路径：{raw}")
    normalized = posixpath.normpath(raw)
    if normalized in ("", ".") or normalized.startswith("../"):
        raise EffectPluginArchiveInvalid(f"归档路径越界：{raw}")
    parts = normalized.split("/")
    if any(
        part in ("", ".", "..", "__MACOSX") or part.startswith(".")
        for part in parts
    ):
        raise EffectPluginArchiveInvalid(f"归档包含隐藏或系统目录：{raw}")
    return normalized


def _is_symlink(info: ZipInfo) -> bool:
    """判断归档条目是否为符号链接。

    Args: info。
    """
    mode = info.external_attr >> 16
    return stat.S_ISLNK(mode)


def has_valid_image_magic(ext: str, payload: bytes) -> bool:
    """按图片扩展名校验基本 PNG、JPEG 或 WebP 文件头魔数。

    Args: ext, payload。
    """
    normalized = ext.lstrip(".").lower()
    if normalized == "png":
        return payload.startswith(_PNG_MAGIC)
    if normalized in ("jpg", "jpeg"):
        return payload.startswith(_JPEG_MAGIC)
    if normalized == "webp":
        return (
            len(payload) >= _WEBP_HEADER_BYTES
            and payload[:4] == b"RIFF"
            and payload[8:_WEBP_HEADER_BYTES] == b"WEBP"
        )
    return False


def _check_image_magic(path: str, payload: bytes) -> None:
    """校验图片文件内容头与扩展名一致。

    Args: path, payload。
    """
    ext = posixpath.splitext(path)[1].lower()
    label = _IMAGE_EXT_LABELS.get(ext)
    if label is not None and not has_valid_image_magic(ext, payload):
        raise EffectPluginArchiveInvalid(f"{label} 文件头校验失败：{path}")


def _extract_files(archive_bytes: bytes) -> list[ExtractedPluginFile]:
    """解析插件归档字节并返回已校验文件列表。

    Args: archive_bytes。
    """
    if not archive_bytes:
        raise EffectPluginArchiveInvalid("插件包为空")
    if len(archive_bytes) > MAX_ARCHIVE_BYTES:
        raise EffectPluginArchiveInvalid("插件压缩包超过 5 MiB 上限")
    try:
        archive = ZipFile(io.BytesIO(archive_bytes))
    except (BadZipFile, OSError) as error:
        raise EffectPluginArchiveInvalid("无法解析 ZIP 插件包") from error
    with archive:
        return _read_zip_entries(archive)


def _read_bounded_member(
    archive: ZipFile, info: ZipInfo, path: str, remaining_total: int
) -> bytes:
    """按大小上限读取单个归档条目内容。

    Args: archive, info, path, remaining_total。
    """
    if info.compress_type not in _ALLOWED_ZIP_METHODS:
        raise EffectPluginArchiveInvalid(f"不支持的压缩方式：{path}")
    if info.file_size > MAX_SINGLE_FILE_BYTES:
        raise EffectPluginArchiveInvalid(f"单文件体积超出 2 MiB 上限：{path}")
    if info.file_size > remaining_total:
        raise EffectPluginArchiveInvalid("解压后总大小超出 10 MiB 上限")
    chunks = bytearray()
    try:
        with archive.open(info, "r") as stream:
            while chunk := stream.read(_ZIP_READ_CHUNK_BYTES):
                chunks.extend(chunk)
                if len(chunks) > MAX_SINGLE_FILE_BYTES:
                    raise EffectPluginArchiveInvalid(
                        f"单文件体积超出 2 MiB 上限：{path}"
                    )
                if len(chunks) > remaining_total:
                    raise EffectPluginArchiveInvalid(
                        "解压后总大小超出 10 MiB 上限"
                    )
            decompressor = getattr(stream, "_decompressor", None)
            if decompressor is not None and (
                not getattr(decompressor, "eof", True)
                or bool(getattr(decompressor, "unconsumed_tail", b""))
            ):
                raise EffectPluginArchiveInvalid(
                    f"压缩包条目体积声明与内容不符：{path}"
                )
    except (BadZipFile, zlib.error, EOFError, RuntimeError, OSError) as error:
        raise EffectPluginArchiveInvalid("无法解析 ZIP 插件包") from error
    return bytes(chunks)


def _read_zip_entries(archive: ZipFile) -> list[ExtractedPluginFile]:
    """遍历并校验归档内的全部有效文件条目。

    Args: archive。
    """
    extracted: list[ExtractedPluginFile] = []
    seen: set[str] = set()
    total_size = 0
    for info in archive.infolist():
        if info.is_dir():
            continue
        if _is_symlink(info):
            raise EffectPluginArchiveInvalid(
                f"插件包禁止符号链接：{info.filename}"
            )
        path = _normalize_member_path(info.filename)
        if path in seen:
            raise EffectPluginArchiveInvalid(f"插件包存在重复路径：{path}")
        seen.add(path)
        if len(extracted) >= MAX_FILE_COUNT:
            raise EffectPluginArchiveInvalid(
                f"插件包文件数量超过 {MAX_FILE_COUNT} 上限"
            )
        ext = posixpath.splitext(path)[1].lower()
        content_type = _ALLOWED_EXTENSIONS.get(ext)
        if content_type is None:
            raise EffectPluginArchiveInvalid(f"不允许的文件类型：{path}")
        payload = _read_bounded_member(
            archive, info, path, MAX_UNCOMPRESSED_BYTES - total_size
        )
        total_size += len(payload)
        _check_image_magic(path, payload)
        extracted.append(
            ExtractedPluginFile(
                path=path,
                payload=payload,
                content_type=content_type,
                sha256=hashlib.sha256(payload).hexdigest(),
            )
        )
    return extracted


def _reject_non_finite(token: str) -> NoReturn:
    """拒绝 JSON 中的非有限数值常量。

    Args: token。
    """
    raise EffectPluginManifestInvalid(f"JSON 包含非有限数值：{token}")


def _parse_json_file(
    file_map: dict[str, ExtractedPluginFile], path: str
) -> Any:
    """解析插件包内指定路径的 JSON 文件。

    Args: file_map, path。
    """
    entry = file_map.get(path)
    if entry is None:
        raise EffectPluginManifestInvalid(f"插件包缺少必需文件：{path}")
    try:
        return json.loads(
            entry.payload.decode("utf-8"),
            parse_constant=_reject_non_finite,
        )
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise EffectPluginManifestInvalid(f"JSON 格式无效：{path}") from error


def _consume_quoted(source: str, start: int, quote: str) -> int:
    """跳过字符串字面量并返回结束位置。

    Args: source, start, quote。
    """
    index = start + 1
    length = len(source)
    while index < length:
        ch = source[index]
        if ch == "\\":
            index += 2
            continue
        if ch == quote:
            return index + 1
        index += 1
    return length


def _consume_comment(source: str, start: int) -> int:
    """跳过单行或多行注释并返回结束位置。

    Args: source, start。
    """
    if source.startswith("//", start):
        end = source.find("\n", start + 2)
        return len(source) if end == -1 else end
    end = source.find("*/", start + 2)
    return len(source) if end == -1 else end + 2


def _strip_js_comments(source: str) -> str:
    """移除脚本中的注释同时保留字符串内容。

    Args: source。
    """
    out: list[str] = []
    index = 0
    length = len(source)
    while index < length:
        ch = source[index]
        if ch in ("'", '"', "`"):
            end = _consume_quoted(source, index, ch)
            out.append(source[index:end])
            index = end
            continue
        if source.startswith(("//", "/*"), index):
            end = _consume_comment(source, index)
            out.append("\n" if "\n" in source[index:end] else " ")
            index = end
            continue
        out.append(ch)
        index += 1
    return "".join(out)


def _decode_js_unicode_escapes(code: str) -> str:
    """将文本中的 Unicode 转义序列还原为对应字符。

    Args: code。
    """

    def _replace(match: re.Match[str]) -> str:
        """转换单个 Unicode 转义匹配项。Args: match。"""
        token = match.group(0)[2:]
        hex_part = token[1:-1] if token.startswith("{") else token
        try:
            return chr(int(hex_part, 16))
        except ValueError:
            return match.group(0)

    return _UNICODE_ESCAPE_RE.sub(_replace, code)


def _scan_esm(
    entry: ExtractedPluginFile, *, should_require_default_export: bool = True
) -> list[str]:
    """对 ESM 脚本文件执行静态安全扫描并返回提示列表。

    Args: entry, should_require_default_export。
    """
    if len(entry.payload) > MAX_ESM_BYTES:
        raise EffectPluginSecurityRejected(
            f"ESM 入口文件超过 {MAX_ESM_BYTES // 1024} KiB 上限：{entry.path}"
        )
    try:
        source = entry.payload.decode("utf-8")
    except UnicodeDecodeError as error:
        raise EffectPluginSecurityRejected(
            f"ESM 入口必须为 UTF-8 文本：{entry.path}"
        ) from error
    cleaned = _decode_js_unicode_escapes(_strip_js_comments(source))
    for reason, pattern in _ESM_FORBIDDEN:
        if pattern.search(cleaned):
            raise EffectPluginSecurityRejected(f"{reason}（{entry.path}）")
    if should_require_default_export and "export default" not in cleaned:
        raise EffectPluginSecurityRejected(
            "ESM 入口必须包含 `export default` 工厂函数" f"（{entry.path}）"
        )
    return ["ESM 插件将由平台受控上下文与异常熔断器隔离运行"]


def _scan_glsl(entry: ExtractedPluginFile) -> None:
    """对 GLSL 着色器文件执行静态安全校验。

    Args: entry。
    """
    if len(entry.payload) > MAX_GLSL_BYTES:
        raise EffectPluginSecurityRejected(
            f"GLSL 文件超过 {MAX_GLSL_BYTES // 1024} KiB 上限：{entry.path}"
        )
    try:
        source = entry.payload.decode("utf-8")
    except UnicodeDecodeError as error:
        raise EffectPluginSecurityRejected(
            f"GLSL 文件必须为 UTF-8 文本：{entry.path}"
        ) from error
    cleaned = _strip_js_comments(source)
    for reason, pattern in _GLSL_FORBIDDEN:
        if pattern.search(cleaned):
            raise EffectPluginSecurityRejected(f"{reason}（{entry.path}）")
    if "void main" not in cleaned:
        raise EffectPluginSecurityRejected(
            f"GLSL 缺少 main() 入口：{entry.path}"
        )


def _validate_shader_runtime(
    manifest: EffectPluginManifestIn, file_map: dict[str, ExtractedPluginFile]
) -> None:
    """校验着色器类型插件的入口定义与引用着色器。

    Args: manifest, file_map。
    """
    raw = _parse_json_file(file_map, manifest.entry)
    if not isinstance(raw, dict):
        raise EffectPluginManifestInvalid("shader.json 必须是 JSON 对象")
    spec = cast(dict[str, Any], raw)
    geom_raw = spec.get("geometry")
    if not isinstance(geom_raw, dict):
        raise EffectPluginManifestInvalid(
            "shader.json 的 geometry.kind 不在受支持几何白名单内"
        )
    geom = cast(dict[str, Any], geom_raw)
    if geom.get("kind") not in _SHADER_GEOMETRIES:
        raise EffectPluginManifestInvalid(
            "shader.json 的 geometry.kind 不在受支持几何白名单内"
        )
    mat_raw = spec.get("material")
    if not isinstance(mat_raw, dict):
        raise EffectPluginManifestInvalid("shader.json 缺少 material 定义")
    mat = cast(dict[str, Any], mat_raw)
    for key in ("vertexShader", "fragmentShader"):
        shader_path = mat.get(key)
        if not isinstance(shader_path, str) or shader_path not in file_map:
            raise EffectPluginManifestInvalid(
                f"shader.json 引用的着色器文件不存在：{key}"
            )
        _scan_glsl(file_map[shader_path])


def _validate_declarative_runtime(
    manifest: EffectPluginManifestIn, file_map: dict[str, ExtractedPluginFile]
) -> None:
    """校验声明式模板类型插件的入口定义。

    Args: manifest, file_map。
    """
    raw = _parse_json_file(file_map, manifest.entry)
    if not isinstance(raw, dict):
        raise EffectPluginManifestInvalid("declarative 模板必须是 JSON 对象")
    spec = cast(dict[str, Any], raw)
    target = spec.get("targetKind")
    if target not in _DECLARATIVE_TARGETS:
        raise EffectPluginManifestInvalid(
            f"declarative 模板 targetKind 不受支持：{target}"
        )


def _validate_runtime_files(
    manifest: EffectPluginManifestIn, file_map: dict[str, ExtractedPluginFile]
) -> list[str]:
    """按运行时类型校验插件包内的入口及资源文件。

    Args: manifest, file_map。
    """
    mjs_files = [path for path in file_map if path.lower().endswith(".mjs")]
    if manifest.runtime != "esm" and mjs_files:
        raise EffectPluginSecurityRejected(
            f"非 esm 运行时插件禁止包含 .mjs 文件：{mjs_files[0]}"
        )
    if not manifest.entry:
        raise EffectPluginManifestInvalid("上传插件的 entry 路径不能为空")
    if manifest.entry not in file_map:
        raise EffectPluginManifestInvalid(
            f"plugin.json 声明的 entry 文件不存在：{manifest.entry}"
        )
    if manifest.thumbnail and manifest.thumbnail not in file_map:
        raise EffectPluginManifestInvalid(
            f"plugin.json 声明的封面图不存在：{manifest.thumbnail}"
        )
    if manifest.runtime == "shader":
        _validate_shader_runtime(manifest, file_map)
        return []
    if manifest.runtime == "declarative":
        _validate_declarative_runtime(manifest, file_map)
        return []
    warnings = _scan_esm(file_map[manifest.entry])
    for extra_path in mjs_files:
        if extra_path != manifest.entry:
            _scan_esm(file_map[extra_path], should_require_default_export=False)
    return warnings


def validate_plugin_archive(
    archive_bytes: bytes, *, allow_builtin_prefix: bool = False
) -> ValidatedPluginBundle:
    """解包并完整校验一份 `.dtefx.zip` 插件归档。

    Args: archive_bytes, allow_builtin_prefix。
    """
    files = _extract_files(archive_bytes)
    file_map = {item.path: item for item in files}
    raw_manifest = _parse_json_file(file_map, "plugin.json")
    try:
        manifest = EffectPluginManifestIn.model_validate(raw_manifest)
    except ValidationError as error:
        first = error.errors()[0]
        loc = ".".join(str(part) for part in first.get("loc", ()))
        msg = str(first.get("msg", "清单校验失败"))
        raise EffectPluginManifestInvalid(
            f"plugin.json 校验失败（{loc}）：{msg}" if loc else msg
        ) from error
    if not allow_builtin_prefix and manifest.slug.startswith("builtin."):
        raise EffectPluginManifestInvalid(
            "上传插件的 slug 禁止使用保留前缀 builtin."
        )
    warnings = _validate_runtime_files(manifest, file_map)
    manifest_payload = manifest.model_dump(
        mode="json", by_alias=True, exclude_none=True
    )
    digest = hashlib.sha256(archive_bytes).hexdigest()
    return ValidatedPluginBundle(
        manifest=manifest,
        manifest_payload=manifest_payload,
        files=tuple(files),
        checksum=digest,
        package_size_bytes=len(archive_bytes),
        warnings=tuple(warnings),
    )
