/** @fileoverview 素材库的类型标签、文件格式与列表空态。 */
import {
  ASSET_KINDS,
  type AssetKind,
  type DtDataViewEmpty,
} from '@dt/contracts'

import type { Asset, AssetKindSpec } from '@/api/assets'

const KIND_INFO = {
  image: { label: '图片', icon: 'image' },
  icon: { label: '图标', icon: 'palette' },
  model: { label: '三维模型', icon: 'layers' },
}

const FORMATS = new Map([
  ['image/png', 'PNG'],
  ['image/jpeg', 'JPEG'],
  ['image/webp', 'WebP'],
  ['image/svg+xml', 'SVG'],
  ['model/gltf+json', 'glTF'],
  ['model/gltf-binary', 'GLB'],
])

export const EFFECT_PLUGIN_TAB = 'effect-plugin' as const
export type AssetsTab = AssetKind | typeof EFFECT_PLUGIN_TAB

/** 生成类型切换选项（含全局三维特效插件中心）。 @param kinds 服务端类型目录 */
export function assetKindOptions(kinds: readonly AssetKindSpec[]) {
  return [
    ...ASSET_KINDS.map((value) => ({
      value,
      label:
        kinds.find((item) => item.kind === value)?.label ??
        KIND_INFO[value].label,
      icon: KIND_INFO[value].icon,
    })),
    { value: EFFECT_PLUGIN_TAB, label: '特效插件', icon: 'sparkles' },
  ]
}

/** 显示常见素材格式。 @param asset 当前素材 */
export function assetFormat(asset: Asset): string {
  const format = FORMATS.get(asset.contentType)
  if (format !== undefined) return format
  const suffix = asset.name.split('.').pop()?.toLowerCase()
  if (suffix === 'glb') return 'GLB'
  if (suffix === 'gltf') return 'glTF'
  return KIND_INFO[asset.kind].label
}

/** 区分列表为空与搜索无结果。 @param kind 素材类型 @param keyword 搜索词 */
export function assetEmpty(kind: AssetKind, keyword: string): DtDataViewEmpty {
  const { icon } = KIND_INFO[kind]
  if (keyword === '') {
    return { icon, title: '当前类型暂无素材', hint: '可切换类型浏览其他素材' }
  }
  return {
    icon: 'search',
    title: `未找到名称包含「${keyword}」的素材`,
    hint: '请调整关键词或清空搜索条件。',
  }
}
