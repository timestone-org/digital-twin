"""定义素材域业务异常及其错误码与 HTTP 状态（领域号 15）。"""

from lib.errors import AppError


class AssetKindUnknown(AppError):
    """不是已登记的素材类型。"""

    code = 41501
    http_status = 400


class AssetTypeRejected(AppError):
    """内容类型不在这一类素材的白名单里。"""

    code = 41502
    http_status = 400


class AssetTooLarge(AppError):
    """超过这一类素材的大小上限。"""

    code = 41503
    http_status = 400


class AssetNotFound(AppError):
    """没有这个素材。"""

    code = 41504
    http_status = 404


class AssetUploadMissing(AppError):
    """已签发上传凭证但未找到上传对象。"""

    code = 41505
    http_status = 409


class AssetNotCompressible(AppError):
    """该素材类型不支持生成压缩档。"""

    code = 41506
    http_status = 400


class AssetStoreUnavailable(AppError):
    """对象存储不可达或拒绝了操作。"""

    code = 51501
    http_status = 503


class AssetReplaceConflict(AppError):
    """素材内容已被另一次上传更新。"""

    code = 41507
    http_status = 409


class ModelEffectNotFound(AppError):
    """没有这个模型特效。"""

    code = 41508
    http_status = 404


class ModelEffectInvalid(AppError):
    """模型特效文件格式或大小不合法。"""

    code = 41509
    http_status = 400


class EffectPluginArchiveInvalid(AppError):
    """特效插件归档包结构、大小或文件类型不合法。"""

    code = 41510
    http_status = 400


class EffectPluginManifestInvalid(AppError):
    """特效插件清单或配置 Schema 校验失败。"""

    code = 41511
    http_status = 400


class EffectPluginSecurityRejected(AppError):
    """特效插件包未通过安全扫描。"""

    code = 41512
    http_status = 400


class EffectPluginEsmDisabled(AppError):
    """当前部署未启用 ESM 脚本类特效插件。"""

    code = 41513
    http_status = 403


class EffectPluginNotFound(AppError):
    """找不到指定的特效插件或版本。"""

    code = 41514
    http_status = 404


class EffectPluginConflict(AppError):
    """插件标识或版本号已存在。"""

    code = 41515
    http_status = 409


class EffectPluginInUse(AppError):
    """该插件版本仍被模型特效方案引用，无法删除。"""

    code = 41516
    http_status = 409


class EffectPluginBuiltinProtected(AppError):
    """内置标准特效插件不允许停用、覆盖或删除。"""

    code = 41517
    http_status = 400
