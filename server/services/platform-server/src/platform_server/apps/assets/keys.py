"""提供素材、特效与插件的对象存储键路径推导函数。"""

import uuid

from platform_server.apps.assets import variants

# 匿名可读的对象前缀白名单
PUBLIC_PREFIXES = ("models/", "images/", "icons/", "effect-plugins/")

STAGING_PREFIX = "staging/"  # 未校验上传的暂存前缀


def upload_claim_key(asset_id: uuid.UUID) -> str:
    """生成首次确认的持久认领对象键。Args: asset_id。"""
    return f"upload-claims/{asset_id}"


def confirmation_prefix(asset_id: uuid.UUID) -> str:
    """生成首次确认的候选对象前缀。Args: asset_id。"""
    return f"{STAGING_PREFIX}confirmations/{asset_id}/"


def staging_key(kind: str, asset_id: uuid.UUID) -> str:
    """生成素材直传暂存对象键。Args: kind, asset_id。"""
    return f"{STAGING_PREFIX}{kind}/{asset_id}"


def model_prefix(asset_id: uuid.UUID) -> str:
    """生成模型素材的对象前缀。Args: asset_id。"""
    return f"models/{asset_id}/"


def model_key(asset_id: uuid.UUID) -> str:
    """生成模型原件的对象键。Args: asset_id。"""
    return f"{model_prefix(asset_id)}{variants.ORIGINAL}"


def model_variant_key(asset_id: uuid.UUID, variant: str) -> str:
    """生成指定压缩档的模型对象键。

    Args: asset_id, variant。
    """
    if variant == variants.ORIGINAL:
        return model_key(asset_id)
    return f"{model_prefix(asset_id)}{variant}"


def image_key(asset_id: uuid.UUID) -> str:
    """生成图片素材的对象键。Args: asset_id。"""
    return f"images/{asset_id}"


def icon_key(asset_id: uuid.UUID) -> str:
    """生成图标素材的对象键。Args: asset_id。"""
    return f"icons/{asset_id}"


def object_key(kind: str, asset_id: uuid.UUID) -> str:
    """生成指定类型素材的正式对象键。

    Args: kind, asset_id。
    """
    builders = {
        "model": model_key,
        "image": image_key,
        "icon": icon_key,
    }
    return builders[kind](asset_id)


def owned_prefix(kind: str, asset_id: uuid.UUID) -> str:
    """生成删除素材时需清理的对象前缀。

    Args: kind, asset_id。
    """
    return (
        model_prefix(asset_id)
        if kind == "model"
        else object_key(kind, asset_id)
    )


def is_public(key: str) -> bool:
    """判断对象键是否位于匿名可读前缀下。Args: key。"""
    return key.startswith(PUBLIC_PREFIXES)


def revision_key(
    asset_id: uuid.UUID, revision: uuid.UUID | None, variant: str = "original"
) -> str:
    """生成指定内容版本与压缩档的模型对象键。

    Args: asset_id, revision, variant。
    """
    if revision is None:
        return model_variant_key(asset_id, variant)
    return f"{model_prefix(asset_id)}revisions/{revision}/{variant}"


def replacement_key(asset_id: uuid.UUID, upload_id: uuid.UUID) -> str:
    """生成模型替换的暂存对象键。Args: asset_id, upload_id。"""
    return f"staging/replacements/{asset_id}/{upload_id}"


def model_effect_key(asset_id: uuid.UUID, effect_id: uuid.UUID) -> str:
    """生成模型特效文件的正式对象键。

    Args: asset_id, effect_id。
    """
    return f"{model_prefix(asset_id)}effects/{effect_id}.json"


def model_effect_staging_key(
    asset_id: uuid.UUID, effect_id: uuid.UUID, token: uuid.UUID
) -> str:
    """生成模型特效更新的暂存对象键。

    Args: asset_id, effect_id, token。
    """
    return f"{STAGING_PREFIX}model-effects/{asset_id}/{effect_id}/{token}.json"


def effect_plugin_prefix(plugin_id: uuid.UUID) -> str:
    """生成特效插件的公开对象前缀。Args: plugin_id。"""
    return f"effect-plugins/{plugin_id}/"


def effect_plugin_thumbnail_key(plugin_id: uuid.UUID, ext: str) -> str:
    """生成特效插件封面的公开对象键。Args: plugin_id, ext。"""
    clean_ext = ext.lstrip(".").lower()
    return f"{effect_plugin_prefix(plugin_id)}cover.{clean_ext}"


def effect_plugin_public_prefix(plugin_id: uuid.UUID, version: str) -> str:
    """生成已发布插件版本的公开前缀。Args: plugin_id, version。"""
    return f"{effect_plugin_prefix(plugin_id)}{version}/"


def effect_plugin_staging_root(plugin_id: uuid.UUID) -> str:
    """生成特效插件的暂存对象根前缀。Args: plugin_id。"""
    return f"{STAGING_PREFIX}effect-plugins/{plugin_id}/"


def effect_plugin_staging_prefix(plugin_id: uuid.UUID, version: str) -> str:
    """生成草稿插件版本的暂存前缀。Args: plugin_id, version。"""
    return f"{effect_plugin_staging_root(plugin_id)}{version}/"


def effect_plugin_public_key(
    plugin_id: uuid.UUID, version: str, relative_path: str
) -> str:
    """生成已发布插件内单个文件的公开对象键。

    Args: plugin_id, version, relative_path。
    """
    clean = relative_path.lstrip("/")
    return f"{effect_plugin_public_prefix(plugin_id, version)}{clean}"


def effect_plugin_staging_key(
    plugin_id: uuid.UUID, version: str, relative_path: str
) -> str:
    """生成草稿插件内单个文件的暂存对象键。

    Args: plugin_id, version, relative_path。
    """
    clean = relative_path.lstrip("/")
    return f"{effect_plugin_staging_prefix(plugin_id, version)}{clean}"
