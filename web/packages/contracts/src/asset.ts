/** @fileoverview 素材引用、对象键与公开取回地址的契约类型及拼装函数。 */

// 素材类型集合
export const ASSET_KINDS = ['model', 'image', 'icon'] as const
/** 素材类型。 */
export type AssetKind = (typeof ASSET_KINDS)[number]

// 三维模型压缩画质档位集合（original 为原件，high/medium/low 为画质档）
export const MODEL_VARIANTS = ['original', 'high', 'medium', 'low'] as const
/** 三维模型压缩档位。 */
export type ModelVariant = (typeof MODEL_VARIANTS)[number]

// 平台派生的模型压缩档位集合
export const DERIVED_MODEL_VARIANTS = ['high', 'medium', 'low'] as const
/** 平台派生的模型压缩档位。 */
export type DerivedModelVariant = (typeof DERIVED_MODEL_VARIANTS)[number]

export const ASSET_REF_PREFIX = 'asset:' // 素材引用串前缀

/**
 * 将素材 ID 格式化为引用串。
 * @param assetId 素材 ID
 */
export function assetRef(assetId: string): string {
  return `${ASSET_REF_PREFIX}${assetId}`
}

/**
 * 解析素材引用串中的 ID，格式不合法时返回 null。
 * @param ref 持久化引用串
 */
export function parseAssetRef(ref: string): string | null {
  const text = ref.trim()
  if (!text.startsWith(ASSET_REF_PREFIX)) return null
  const id = text.slice(ASSET_REF_PREFIX.length)
  return UUID_RE.test(id) ? id : null
}

// 标准 UUID 格式正则
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 获取指定类型素材的对象键。
 * @param kind 素材类型
 * @param assetId 素材 ID
 */
export function assetObjectKey(kind: AssetKind, assetId: string): string {
  const builders: Record<AssetKind, (id: string) => string> = {
    model: (id) => `models/${id}/original`,
    image: (id) => `images/${id}`,
    icon: (id) => `icons/${id}`,
  }
  return builders[kind](assetId)
}

/**
 * 构造指定画质档位模型的取回地址；引用不合法时返回空串。
 * @param base 取回地址前缀
 * @param ref 持久化模型引用串
 * @param variant 模型档位
 */
export function modelVariantUrl(
  base: string,
  ref: string,
  variant: ModelVariant,
): string {
  const id = parseAssetRef(ref)
  if (id === null) return ''
  return `${withSlash(base)}resolve/models/${id}/${variant}`
}

/**
 * 获取模型特效包的对象键。
 * @param assetId 模型素材 ID
 * @param effectId 特效 ID
 */
export function modelEffectObjectKey(
  assetId: string,
  effectId: string,
): string {
  return `models/${assetId}/effects/${effectId}.json`
}

/**
 * 构造模型特效包的取回地址；引用或特效 ID 不合法时返回空串。
 * @param base 取回地址前缀
 * @param ref 持久化模型引用串
 * @param effectId 特效 ID
 */
export function modelEffectUrl(
  base: string,
  ref: string,
  effectId: string,
): string {
  const assetId = parseAssetRef(ref)
  const cleanEffectId = effectId.trim()
  if (assetId === null || !UUID_RE.test(cleanEffectId)) return ''
  return `${withSlash(base)}${modelEffectObjectKey(assetId, cleanEffectId)}`
}

/**
 * 获取已发布特效插件版本的公开对象前缀。
 * @param pluginId 插件 ID
 * @param version 插件版本号
 */
export function effectPluginPublicPrefix(
  pluginId: string,
  version: string,
): string {
  return `effect-plugins/${pluginId}/${version}/`
}

const PLUGIN_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/ // 插件版本号格式正则
const UNSAFE_PATH_CHARS_RE = /[\\?#%]/ // 相对路径禁止字符正则

/**
 * 判断字符串中是否包含 ASCII 控制字符。
 * @param value 待检测字符串
 */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * 构造已发布特效插件包内文件的公开取回地址；参数不合法时返回空串。
 * @param base 取回地址前缀
 * @param pluginId 插件 ID
 * @param version 插件版本号
 * @param relPath 包内相对路径
 */
export function effectPluginFileUrl(
  base: string,
  pluginId: string,
  version: string,
  relPath: string,
): string {
  const cleanId = pluginId.trim()
  const cleanVer = version.trim()
  const cleanRel = relPath.trim().replace(/^\/+/, '')
  if (
    !UUID_RE.test(cleanId) ||
    !PLUGIN_VERSION_RE.test(cleanVer) ||
    cleanVer.includes('..') ||
    cleanRel === '' ||
    UNSAFE_PATH_CHARS_RE.test(cleanRel) ||
    hasControlChar(cleanRel)
  ) {
    return ''
  }
  const segments = cleanRel.split('/')
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    return ''
  }
  const encodedRel = segments.map((seg) => encodeURIComponent(seg)).join('/')
  return `${withSlash(base)}${effectPluginPublicPrefix(cleanId, cleanVer)}${encodedRel}`
}

/**
 * 根据素材引用串构造可访问地址；引用不合法时返回空串。
 * @param base 取回地址前缀
 * @param kind 素材类型
 * @param ref 持久化引用串
 */
export function assetUrl(base: string, kind: AssetKind, ref: string): string {
  const id = parseAssetRef(ref)
  if (id === null) return ''
  if (kind === 'model') return modelVariantUrl(base, ref, 'original')
  return `${withSlash(base)}${assetObjectKey(kind, id)}`
}

/**
 * 确保前缀字符串以斜杠结尾。
 * @param base 地址前缀
 */
function withSlash(base: string): string {
  return base.endsWith('/') ? base : `${base}/`
}
