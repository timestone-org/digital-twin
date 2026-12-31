"""生成知识库原件、暂存区与派生物的对象存储键和前缀。"""

import re
import uuid

PREFIX = "knowledge"  # 知识库对象存储前缀
STAGING = f"{PREFIX}/staging"  # 未校验上传暂存前缀

_SAFE_SUFFIX = re.compile(r"^\.[a-z0-9]{1,12}$")  # 允许的文件后缀格式


def suffix_of(filename: str) -> str:
    """提取可安全用于对象键的文件后缀，不合法时返回空串。

    Args: filename。
    """
    _head, dot, tail = filename.rpartition(".")
    if not dot:
        return ""
    candidate = f".{tail.lower()}"
    return candidate if _SAFE_SUFFIX.match(candidate) else ""


def staging_key(base_id: uuid.UUID, document_id: uuid.UUID, suffix: str) -> str:
    """生成未校验上传原件的暂存对象键。

    Args: base_id, document_id, suffix。
    """
    return f"{STAGING}/{base_id}/{document_id}{suffix}"


def document_key(
    base_id: uuid.UUID, document_id: uuid.UUID, suffix: str
) -> str:
    """生成正式文档原件的对象键。

    Args: base_id, document_id, suffix。
    """
    return f"{PREFIX}/{base_id}/{document_id}{suffix}"


def document_prefix(base_id: uuid.UUID, document_id: uuid.UUID) -> str:
    """生成指定文档派生物的对象前缀。

    Args: base_id, document_id。
    """
    return f"{PREFIX}/{base_id}/{document_id}/"


def figure_key(
    base_id: uuid.UUID,
    document_id: uuid.UUID,
    content_hash: str,
    suffix: str,
) -> str:
    """生成文档内嵌图片的对象键。

    Args: base_id, document_id, content_hash, suffix。
    """
    return (
        f"{document_prefix(base_id, document_id)}figures/{content_hash}{suffix}"
    )


def preview_key(base_id: uuid.UUID, document_id: uuid.UUID) -> str:
    """生成文档派生预览 PDF 的对象键。

    Args: base_id, document_id。
    """
    return f"{document_prefix(base_id, document_id)}preview.pdf"


def base_prefix(base_id: uuid.UUID) -> str:
    """生成指定知识库全部原件的对象前缀。

    Args: base_id。
    """
    return f"{PREFIX}/{base_id}/"
