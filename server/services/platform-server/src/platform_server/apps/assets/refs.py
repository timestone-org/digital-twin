"""提供素材引用串的构造与解析能力。"""

import uuid

ASSET_REF_PREFIX = "asset:"  # 素材引用前缀


def asset_ref(asset_id: uuid.UUID) -> str:
    """根据素材标识构造引用串。

    Args: asset_id。
    """
    return f"{ASSET_REF_PREFIX}{asset_id}"


def parse_asset_ref(ref: str) -> uuid.UUID | None:
    """从引用串解析素材标识，格式无效时返回空。

    Args: ref。
    """
    text = ref.strip()
    if not text.startswith(ASSET_REF_PREFIX):
        return None
    try:
        return uuid.UUID(text[len(ASSET_REF_PREFIX) :])
    except ValueError:
        return None
