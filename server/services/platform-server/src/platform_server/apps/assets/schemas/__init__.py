"""素材面的入参与出参。ORM 模型绝不直接返给 HTTP 层。"""

from platform_server.apps.assets.schemas.asset import (
    AssetKindOut,
    AssetOut,
    AssetUpdateIn,
    AssetVariantOut,
    FinalizeUploadIn,
    PresignUploadIn,
    UploadTicketOut,
)
from platform_server.apps.assets.schemas.effect import (
    ModelEffectCameraPresetOut,
    ModelEffectCreateIn,
    ModelEffectDefinitionIn,
    ModelEffectLayerOut,
    ModelEffectManifestOut,
    ModelEffectOption,
    ModelEffectOut,
    ModelEffectScenarioOut,
    ModelEffectThemeOut,
    ModelEffectUpdateIn,
    ModelEffectVariableOut,
)

__all__ = [
    "AssetKindOut",
    "AssetOut",
    "AssetUpdateIn",
    "AssetVariantOut",
    "FinalizeUploadIn",
    "ModelEffectCameraPresetOut",
    "ModelEffectCreateIn",
    "ModelEffectDefinitionIn",
    "ModelEffectLayerOut",
    "ModelEffectManifestOut",
    "ModelEffectOption",
    "ModelEffectOut",
    "ModelEffectScenarioOut",
    "ModelEffectThemeOut",
    "ModelEffectUpdateIn",
    "ModelEffectVariableOut",
    "PresignUploadIn",
    "UploadTicketOut",
]
