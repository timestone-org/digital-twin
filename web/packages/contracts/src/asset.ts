/**
 * @fileoverview 素材引用与它的取回地址。浏览器侧只认这一份拼装。
 *
 * ⚠ 对象键的形状与服务端 `apps/assets/keys.py` 是**同一份契约**：两边漂了不会有
 * 任何一处报错，表现只是取回 404、大屏上那块永远转圈。跨语言一致由服务端的
 * `tests/contract/test_asset_url_contract.py` 读本文件比对钉住。
 *
 * ⚠ 业务配置里只许落 `asset:<uuid>` 引用，不许落 URL：部署地址一换、桶名一换，
 * 存量配置里那条链接就 404，而没有任何一处会报错。
 */

/** 素材类型。⚠ 与服务端 `ASSET_KINDS` 逐字一致。 */
export const ASSET_KINDS = ['model', 'image', 'icon'] as const
export type AssetKind = (typeof ASSET_KINDS)[number]

/**
 * 三维模型的压缩档。⚠ 与服务端 `apps/assets/variants.py` 逐字一致。
 *
 * ⚠ 排的是**画质**不是压缩率：`high` = 高画质（不减面，只做 Draco 无损几何压缩），
 * 不是「高压缩」。反过来命名每次读都要在脑子里翻译一次，而翻译错的那次没有任何提示。
 * `original` 是当前内容版本的上传原件，压缩任务不改写它。
 * 重新上传切换内容版本；压缩失败仍可读取当前原件。
 */
export const MODEL_VARIANTS = ['original', 'high', 'medium', 'low'] as const
export type ModelVariant = (typeof MODEL_VARIANTS)[number]

/** 由本平台压出来的那几档；`original` 不在其中，它不是派生件。 */
export const DERIVED_MODEL_VARIANTS = ['high', 'medium', 'low'] as const
export type DerivedModelVariant = (typeof DERIVED_MODEL_VARIANTS)[number]

export const ASSET_REF_PREFIX = 'asset:'

/** 素材 id → 引用串。 */
export function assetRef(assetId: string): string {
  return `${ASSET_REF_PREFIX}${assetId}`
}

/**
 * 引用串 → 素材 id；形状不对给 null。
 * ⚠ 只认这一种形状：放行裸 uuid 或 URL 的话，存量里那些本该被拒的写法会一路
 * 走到取回，最后表现成 404。
 * @param ref 落库的引用串
 */
export function parseAssetRef(ref: string): string | null {
  const text = ref.trim()
  if (!text.startsWith(ASSET_REF_PREFIX)) return null
  const id = text.slice(ASSET_REF_PREFIX.length)
  return UUID_RE.test(id) ? id : null
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * 某一类素材的对象键。
 * ⚠ 逐类铺满而不是拼字符串：拼出来的键在新增类型时会静默指到一个不存在的
 * 前缀，而这里少一类编译期就报错。
 * @param kind 素材类型
 * @param assetId 素材 id
 */
export function assetObjectKey(kind: AssetKind, assetId: string): string {
  const builders: Record<AssetKind, (id: string) => string> = {
    // 模型的一切都在自己的前缀下，将来的派生件（缩略图、分片清单）也在这里
    model: (id) => `models/${id}/original`,
    image: (id) => `images/${id}`,
    icon: (id) => `icons/${id}`,
  }
  return builders[kind](assetId)
}

/**
 * 某一档模型的取回地址；引用不合法给空串。
 * @param base 取回前缀，末尾带斜杠（例 `/oss/`）
 * @param ref 落库的引用串
 * @param variant 压缩档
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
 * 模型特效包的对象键。
 * ⚠ 与服务端 `apps/assets/keys.py` 的 `model_effect_key` 逐字对齐。
 * @param assetId 模型素材 id
 * @param effectId 特效 id
 */
export function modelEffectObjectKey(
  assetId: string,
  effectId: string,
): string {
  return `models/${assetId}/effects/${effectId}.json`
}

/**
 * 模型特效包的取回地址；引用或特效 id 不合法给空串。
 * @param base 取回前缀，末尾带斜杠（例 `/oss/`）
 * @param ref 落库的模型引用串 `asset:<uuid>`
 * @param effectId 特效 id（UUID）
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
 * 已发布特效插件版本的公开对象前缀。
 * ⚠ 与服务端 `apps/assets/keys.py` 的 `effect_plugin_public_prefix` 逐字对齐。
 * @param pluginId 插件 id
 * @param version 语义化版本号
 */
export function effectPluginPublicPrefix(
  pluginId: string,
  version: string,
): string {
  return `effect-plugins/${pluginId}/${version}/`
}

const PLUGIN_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const UNSAFE_PATH_CHARS_RE = /[\\?#%]/

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * 已发布特效插件包内文件的公开取回地址；参数不合法给空串。
 * @param base 取回前缀，末尾带斜杠（例 `/oss/`）
 * @param pluginId 插件 id（UUID）
 * @param version 语义化版本号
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
 * 引用串 → 可 fetch 的地址；引用不合法给空串。
 * @param base 取回前缀，末尾带斜杠（例 `/oss/`）
 * @param kind 素材类型
 * @param ref 落库的引用串
 */
export function assetUrl(base: string, kind: AssetKind, ref: string): string {
  const id = parseAssetRef(ref)
  if (id === null) return ''
  if (kind === 'model') return modelVariantUrl(base, ref, 'original')
  return `${withSlash(base)}${assetObjectKey(kind, id)}`
}

// ⚠ 末尾补斜杠而不是假定调用方给对：少一个斜杠拼出来的是 `/ossmodels/...`，
// 那是一条谁都解释不了的 404
function withSlash(base: string): string {
  return base.endsWith('/') ? base : `${base}/`
}
