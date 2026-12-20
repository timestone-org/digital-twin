/** @fileoverview 素材库的类型标签、文件格式与列表空态。 */
import {
  ASSET_KINDS,
  type AssetKind,
  type DtDataViewEmpty,
} from '@dt/contracts'

import type { Asset, AssetKindSpec } from '@/api/assets'

// 各素材类型的默认标签与图标
const KIND_INFO = {
  image: { label: '图片', icon: 'image' },
  icon: { label: '图标', icon: 'palette' },
  model: { label: '三维模型', icon: 'layers' },
}

// 常见媒体类型到短格式标签的映射
const FORMATS = new Map([
  ['image/png', 'PNG'],
  ['image/jpeg', 'JPEG'],
  ['image/webp', 'WebP'],
  ['image/svg+xml', 'SVG'],
  ['model/gltf+json', 'glTF'],
  ['model/gltf-binary', 'GLB'],
])

export const EFFECT_PLUGIN_TAB = 'effect-plugin' as const // 特效页签标识
/** 素材库页签取值类型。 */
export type AssetsTab = AssetKind | typeof EFFECT_PLUGIN_TAB

/** 各素材类型的画廊密度与匹配分页档位。 */
export interface AssetGalleryConfig {
  cardMinWidth: string
  defaultPageSize: number
  pageSizeOptions: readonly number[]
}

// 各素材类型的画廊卡片宽度与分页档位配置
export const ASSET_GALLERY_CONFIG: Record<AssetKind, AssetGalleryConfig> = {
  image: {
    cardMinWidth: '12rem',
    defaultPageSize: 40,
    pageSizeOptions: [20, 40, 80, 120],
  },
  icon: {
    cardMinWidth: '9.5rem',
    defaultPageSize: 60,
    pageSizeOptions: [30, 60, 120, 180],
  },
  model: {
    cardMinWidth: '15rem',
    defaultPageSize: 24,
    pageSizeOptions: [12, 24, 48, 96],
  },
}

/** 生成类型切换选项（含全局三维特效中心）。 @param kinds 服务端类型目录 */
export function assetKindOptions(kinds: readonly AssetKindSpec[]) {
  return [
    ...ASSET_KINDS.map((value) => ({
      value,
      label:
        kinds.find((item) => item.kind === value)?.label ??
        KIND_INFO[value].label,
      icon: KIND_INFO[value].icon,
    })),
    { value: EFFECT_PLUGIN_TAB, label: '特效', icon: 'sparkles' },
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
