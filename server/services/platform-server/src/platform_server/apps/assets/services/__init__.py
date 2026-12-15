"""素材库的服务面。跨功能模块只走这里，不许深链到内部文件。"""

from platform_server.apps.assets.services.asset_service import (
    UPLOAD_TTL_S,
    FinalizeRequest,
    UploadRequest,
    delete_asset,
    finalize_upload,
    kind_catalog,
    list_assets,
    needs_compression,
    presign_upload,
    read_asset,
    rename_asset,
    request_recompression,
)
from platform_server.apps.assets.services.model_effect import (
    create_model_effect,
    delete_model_effect,
    list_model_effects,
    read_model_effect,
    update_model_effect,
)

__all__ = [
    "UPLOAD_TTL_S",
    "FinalizeRequest",
    "UploadRequest",
    "create_model_effect",
    "delete_asset",
    "delete_model_effect",
    "finalize_upload",
    "kind_catalog",
    "list_assets",
    "list_model_effects",
    "needs_compression",
    "presign_upload",
    "read_asset",
    "read_model_effect",
    "rename_asset",
    "request_recompression",
    "update_model_effect",
]
