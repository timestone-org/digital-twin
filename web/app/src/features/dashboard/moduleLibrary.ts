/** @fileoverview 模块库的分组、检索及容器与钉位声明查询。 */
import type { ModuleManifest } from '@dt/contracts'

/** 钉位模块被固定的边；非钉位模块为 null。 */
export type PinnedEdge = 'top' | 'bottom' | null

/** 模块库中的单个分类分组。 */
export interface ModuleGroup {
  category: string
  items: readonly ModuleManifest[]
}

const COLLATOR = new Intl.Collator('zh-CN') // 中文拼音定序器

/**
 * 拼接模块清单的可检索文本。
 * @param manifest 模块清单
 */
function searchText(manifest: ModuleManifest): string {
  return [
    manifest.type,
    manifest.displayName,
    manifest.category,
    ...(manifest.keywords ?? []),
  ]
    .join(' ')
    .toLowerCase()
}

/**
 * 按关键字筛选模块清单并按分类分组，组与组内均按中文拼音排序。
 * @param manifests 已注册的全部模块清单
 * @param keyword 搜索关键字，空串表示不筛选
 */
export function groupModules(
  manifests: readonly ModuleManifest[],
  keyword = '',
): ModuleGroup[] {
  const needle = keyword.trim().toLowerCase()
  const matched = manifests.filter(
    (manifest) => needle === '' || searchText(manifest).includes(needle),
  )
  const byCategory = new Map<string, ModuleManifest[]>()
  for (const manifest of matched) {
    const bucket = byCategory.get(manifest.category)
    if (bucket === undefined) byCategory.set(manifest.category, [manifest])
    else bucket.push(manifest)
  }
  return [...byCategory.entries()]
    .map(([category, items]) => ({
      category,
      items: [...items].sort((left, right) =>
        COLLATOR.compare(left.displayName, right.displayName),
      ),
    }))
    .sort((left, right) => COLLATOR.compare(left.category, right.category))
}

/**
 * 判断模块清单声明的节点是否允许容纳子节点。
 * @param manifest 该节点的模块清单
 */
export function acceptsChildren(manifest: ModuleManifest | undefined): boolean {
  return manifest?.isContainer === true
}

/**
 * 获取钉位模块所固定的边，非钉位模块返回 null。
 * @param manifest 模块清单
 */
export function pinnedEdgeOf(manifest: ModuleManifest | undefined): PinnedEdge {
  const region = manifest?.region
  if (region === undefined) return null
  return region === 'footer' ? 'bottom' : 'top'
}

/**
 * 判断模块清单是否为钉位区域模块。
 * @param manifest 模块清单
 */
export function isPinnedRegion(manifest: ModuleManifest | undefined): boolean {
  return pinnedEdgeOf(manifest) !== null
}

export const MODULE_DRAG_MIME = 'application/x-dt-module-type' // 模块库拖放自定义 MIME 类型
