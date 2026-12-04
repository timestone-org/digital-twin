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

/** 生成类型切换选项。 @param kinds 服务端类型目录 */
export function assetKindOptions(kinds: readonly AssetKindSpec[]) {
  return ASSET_KINDS.map((value) => ({
    value,
    label:
      kinds.find((item) => item.kind === value)?.label ??
      KIND_INFO[value].label,
    icon: KIND_INFO[value].icon,
  }))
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
    return { icon, title: '这一类还没有素材', hint: '可切换类型浏览其他素材' }
  }
  return {
    icon: 'search',
    title: `没有名字含「${keyword}」的素材`,
    hint: '换个关键词，或清空搜索查看这一类的全部素材',
  }
}
