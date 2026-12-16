"""特效插件包（.dtefx.zip）的服务端归档解包、清单校验与静态安全扫描。

执行 ADR-0070：防路径穿越、Zip Bomb、非法文件类型、GLSL 异常与 ESM 敏感 API。
"""

import hashlib
import io
import json
import posixpath
import re
import stat
from dataclasses import dataclass
from typing import Any, cast
from zipfile import BadZipFile, ZipFile, ZipInfo

from pydantic import ValidationError

from platform_server.apps.assets.errors import (
    EffectPluginArchiveInvalid,
    EffectPluginManifestInvalid,
    EffectPluginSecurityRejected,
)
from platform_server.apps.assets.schemas.effect_plugin import (
    EffectPluginManifestIn,
)

MAX_ARCHIVE_BYTES = 5 * 1024 * 1024
MAX_UNCOMPRESSED_BYTES = 10 * 1024 * 1024
MAX_FILE_COUNT = 64
MAX_SINGLE_FILE_BYTES = 2 * 1024 * 1024
MAX_GLSL_BYTES = 64 * 1024
MAX_ESM_BYTES = 512 * 1024
_WEBP_HEADER_BYTES = 12

_ALLOWED_EXTENSIONS: dict[str, str] = {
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

_SHADER_GEOMETRIES = frozenset(
    {"box", "cylinder", "sphere", "plane", "ring", "torus", "tube", "cone"}
)
_DECLARATIVE_TARGETS = frozenset(
    {"airflow", "thermal", "mechanics", "holoFloor"}
)

_ESM_FORBIDDEN: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("禁止动态求值 eval", re.compile(r"\beval\s*\(")),
    ("禁止 Function 构造器", re.compile(r"\bFunction\s*\(")),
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
    ("禁止外部模块 import", re.compile(r"(?m)^\s*import\s+")),
    ("禁止动态 import()", re.compile(r"\bimport\s*\(")),
    (
        "禁止 Worker 线程",
        re.compile(r"\b(Worker|SharedWorker|importScripts)\b"),
    ),
    (
        "禁止原型链逃逸",
        re.compile(
            r"(__proto__|constructor\s*\.\s*constructor|prototype\s*\[)"
        ),
    ),
)

_GLSL_FORBIDDEN: tuple[tuple[str, re.Pattern[str]], ...] = (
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
    mode = info.external_attr >> 16
    return stat.S_ISLNK(mode)


def _check_image_magic(path: str, payload: bytes) -> None:
    ext = posixpath.splitext(path)[1].lower()
    if ext == ".png" and not payload.startswith(b"\x89PNG\r\n\x1a\n"):
        raise EffectPluginArchiveInvalid(f"PNG 文件头校验失败：{path}")
    if ext in (".jpg", ".jpeg") and not payload.startswith(b"\xff\xd8\xff"):
        raise EffectPluginArchiveInvalid(f"JPEG 文件头校验失败：{path}")
    if ext == ".webp" and not (
        len(payload) >= _WEBP_HEADER_BYTES
        and payload[:4] == b"RIFF"
        and payload[8:_WEBP_HEADER_BYTES] == b"WEBP"
    ):
        raise EffectPluginArchiveInvalid(f"WEBP 文件头校验失败：{path}")


def _extract_files(archive_bytes: bytes) -> list[ExtractedPluginFile]:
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


def _read_zip_entries(archive: ZipFile) -> list[ExtractedPluginFile]:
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
        payload = archive.read(info)
        if len(payload) > MAX_SINGLE_FILE_BYTES:
            raise EffectPluginArchiveInvalid(
                f"单文件体积超出 2 MiB 上限：{path}"
            )
        total_size += len(payload)
        if total_size > MAX_UNCOMPRESSED_BYTES:
            raise EffectPluginArchiveInvalid("解压后总大小超出 10 MiB 上限")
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


def _parse_json_file(
    file_map: dict[str, ExtractedPluginFile], path: str
) -> Any:
    entry = file_map.get(path)
    if entry is None:
        raise EffectPluginManifestInvalid(f"插件包缺少必需文件：{path}")
    try:
        return json.loads(entry.payload.decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as error:
        raise EffectPluginManifestInvalid(f"JSON 格式无效：{path}") from error


def _strip_js_comments(source: str) -> str:
    without_block = re.sub(r"/\*.*?\*/", " ", source, flags=re.DOTALL)
    return re.sub(r"//[^\n]*", " ", without_block)


def _scan_esm(entry: ExtractedPluginFile) -> list[str]:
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
    cleaned = _strip_js_comments(source)
    for reason, pattern in _ESM_FORBIDDEN:
        if pattern.search(cleaned):
            raise EffectPluginSecurityRejected(f"{reason}（{entry.path}）")
    if "export default" not in cleaned:
        raise EffectPluginSecurityRejected(
            "ESM 入口必须包含 `export default` 工厂函数" f"（{entry.path}）"
        )
    return ["ESM 插件将由平台受控上下文与异常熔断器隔离运行"]


def _scan_glsl(entry: ExtractedPluginFile) -> None:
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
    mjs_files = [path for path in file_map if path.endswith(".mjs")]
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
    return _scan_esm(file_map[manifest.entry])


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
