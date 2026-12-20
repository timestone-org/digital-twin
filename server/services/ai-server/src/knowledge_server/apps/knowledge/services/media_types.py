"""提供原件文件后缀到媒体类型的查询与内联预览安全性判定。"""

_BY_SUFFIX: dict[str, str] = {  # 文件后缀到媒体类型映射
    ".md": "text/markdown; charset=utf-8",
    ".markdown": "text/markdown; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".text": "text/plain; charset=utf-8",
    ".log": "text/plain; charset=utf-8",
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".docx": (
        "application/vnd.openxmlformats-officedocument"
        ".wordprocessingml.document"
    ),
    ".xlsx": (
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
    ),
    ".xlsm": "application/vnd.ms-excel.sheet.macroEnabled.12",
    ".pptx": (
        "application/vnd.openxmlformats-officedocument"
        ".presentationml.presentation"
    ),
}

# 未知后缀默认媒体类型
FALLBACK_MEDIA_TYPE = "application/octet-stream"

_INLINE_SAFE = frozenset(  # 允许内联预览的媒体类型集合
    {
        "application/pdf",
        "image/png",
        "image/jpeg",
        "text/plain",
        "text/markdown",
        "application/json",
    }
)


def media_type_of(suffix: str) -> str:
    """根据文件后缀查询对应媒体类型。Args: suffix。"""
    return _BY_SUFFIX.get(suffix.lower(), FALLBACK_MEDIA_TYPE)


def is_inline_safe(media_type: str) -> bool:
    """判断指定媒体类型是否允许浏览器内联预览。Args: media_type。"""
    return media_type.split(";", 1)[0].strip().lower() in _INLINE_SAFE
