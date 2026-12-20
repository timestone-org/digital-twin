/** @fileoverview 运行态场景工具纯逻辑，涵盖图例归集、截图命名、剖切平面、实体搜索与测距。 */
import { flowKindColor, flowKindLabel, flowKindToken } from './flowColors'
import { tintStopText } from './partTint'
import type { TwinFlowLink, TwinPart, TwinPartTint } from './types'

export const TWIN_LEGEND_GROUPS = ['能量流', '部件染色', '模型特效'] as const // 图例分组列表
/** 场景图例分组类型。 */
export type TwinLegendGroup = (typeof TWIN_LEGEND_GROUPS)[number]

/** 单条场景颜色图例项。 */
export interface TwinLegendEntry {
  group: TwinLegendGroup
  /** 颜色代表的业务含义。 */
  label: string
  /** 主题变量名；无主题变量时为 null。 */
  token: string | null
  /** 默认兜底色值。 */
  color: string
}

/**
 * 归集场景中的去重颜色图例条目。
 * @param flows 归一化后的能量流列表
 * @param parts 归一化后的部件列表
 * @param extra 附加图例条目
 */
export function collectSceneLegend(
  flows: readonly TwinFlowLink[],
  parts: readonly TwinPart[],
  extra: readonly TwinLegendEntry[] = [],
): TwinLegendEntry[] {
  const out: TwinLegendEntry[] = []
  const seen = new Set<string>()
  /**
   * 写入非空且未重复的图例条目。
   * @param entry 待加入的图例条目
   */
  const push = (entry: TwinLegendEntry): void => {
    const key = `${entry.group}\u0000${entry.label}\u0000${entry.color}${entry.token ?? ''}`
    if (entry.label === '' || seen.has(key)) return
    seen.add(key)
    out.push(entry)
  }
  for (const flow of flows) {
    const kind = flow.kind.trim()
    push({
      group: '能量流',
      label: flowKindLabel(kind),
      token: flowKindToken(kind),
      color: flowKindColor(kind),
    })
  }
  for (const part of parts) {
    for (const swatch of tintSwatches(part.tint)) push(swatch)
  }
  for (const item of extra) push(item)
  return out
}

/**
 * 将颜色规格与说明转换为部件染色图例项。
 * @param spec 颜色规格
 * @param label 图例说明文案
 */
function swatchOf(spec: string, label: string): TwinLegendEntry {
  const isToken = spec.startsWith('--')
  return {
    group: '部件染色',
    label,
    token: isToken ? spec : null,
    color: isToken ? 'transparent' : spec,
  }
}

/**
 * 将部件染色规则展开为图例条目列表。
 * @param tint 部件染色规则
 */
function tintSwatches(tint: TwinPartTint | null): TwinLegendEntry[] {
  if (tint === null) return []
  if (tint.mode === 'gradient') {
    const { min, max, from, to } = tint.gradient
    return [swatchOf(from, String(min)), swatchOf(to, String(max))]
  }
  return tint.stops
    .filter((stop) => stop.color !== '')
    .map((stop) => swatchOf(stop.color, tintStopText(stop)))
}

/**
 * 生成去除非法路径字符后的截图文件名。
 * @param title 场景标题
 * @param stamp 时间戳字符串
 */
export function screenshotFileName(title: string, stamp: string): string {
  const safe = title
    .trim()
    .replace(/[\s/\\:*?"<>|]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_TITLE_CHARS)
  return `${safe === '' ? 'twin-scene' : safe}-${stamp}.png`
}

const MAX_TITLE_CHARS = 60 // 截图文件名标题最大长度

/**
 * 将 ISO 时间字符串格式化为紧凑时间戳。
 * @param iso ISO 时间字符串
 */
export function screenshotStamp(iso: string): string {
  const matched = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})/.exec(iso)
  if (matched === null) return 'unknown'
  const [, year, month, day, hour, minute, second] = matched
  return `${year}${month}${day}-${hour}${minute}${second}`
}

export const TWIN_CLIP_AXES = ['none', 'x', 'y', 'z'] as const // 支持的剖切轴列表
/** 场景剖切轴类型，none 表示不剖切。 */
export type TwinClipAxis = (typeof TWIN_CLIP_AXES)[number]

/** 剖切平面参数定义。 */
export interface TwinClipPlane {
  normal: [number, number, number]
  constant: number
}

/**
 * 根据剖切轴与归一化位置计算剖切平面；关闭或包围盒无效时返回 null。
 * @param axis 剖切轴
 * @param ratio 沿轴的归一化位置（0 到 1）
 * @param min 包围盒对应轴下界
 * @param max 包围盒对应轴上界
 */
export function clipPlaneFor(
  axis: TwinClipAxis,
  ratio: number,
  min: number,
  max: number,
): TwinClipPlane | null {
  if (axis === 'none') return null
  if (!Number.isFinite(min) || !Number.isFinite(max) || max <= min) return null
  const clamped = Number.isFinite(ratio) ? Math.min(1, Math.max(0, ratio)) : 0.5
  const at = min + (max - min) * clamped
  const normal: [number, number, number] =
    axis === 'x' ? [-1, 0, 0] : axis === 'y' ? [0, -1, 0] : [0, 0, -1]
  return { normal, constant: at }
}

/** 一条搜索命中。 */
export interface TwinSearchHit {
  kind: 'part' | 'node'
  /** 实体 id；`node` 档即节点名。 */
  id: string
  label: string
  /** 用于定位的节点名。 */
  nodes: readonly string[]
  /** 命中质量：0 = 前缀命中，1 = 子串命中（升序即相关性降序）。 */
  rank: number
}

const DEFAULT_SEARCH_LIMIT = 50 // 场景搜索默认返回条数上限

/** 场景实体搜索数据源。 */
export interface TwinSearchSource {
  parts: readonly TwinPart[]
  namedNodes: readonly string[]
}

/**
 * 计算文本对搜索词的匹配等级，前缀为 0、子串为 1、未命中为 -1。
 * @param text 待匹配文本
 * @param query 小写搜索词
 */
function rankOf(text: string, query: string): number {
  const lower = text.toLowerCase()
  if (lower.startsWith(query)) return 0
  return lower.includes(query) ? 1 : -1
}

/**
 * 按匹配相关性搜索部件名与模型节点名并返回命中结果与总数。
 * @param query 搜索关键词
 * @param source 搜索数据源
 * @param limit 返回条数上限
 */
export function searchSceneEntities(
  query: string,
  source: TwinSearchSource,
  limit: number = DEFAULT_SEARCH_LIMIT,
): { hits: TwinSearchHit[]; total: number } {
  const needle = query.trim().toLowerCase()
  if (needle === '') return { hits: [], total: 0 }
  const hits: TwinSearchHit[] = []

  for (const [index, part] of source.parts.entries()) {
    const label = part.name === '' ? `部件 ${index + 1}` : part.name
    const rank = rankOf(label, needle)
    if (rank >= 0)
      hits.push({ kind: 'part', id: part.id, label, nodes: part.nodes, rank })
  }
  for (const name of source.namedNodes) {
    const rank = rankOf(name, needle)
    if (rank >= 0)
      hits.push({ kind: 'node', id: name, label: name, nodes: [name], rank })
  }

  hits.sort(
    (a, b) =>
      a.rank - b.rank ||
      a.label.length - b.label.length ||
      (a.label < b.label ? -1 : a.label > b.label ? 1 : 0),
  )
  return { hits: hits.slice(0, limit), total: hits.length }
}

const COARSE_DISTANCE = 100 // 按整数显示的距离阈值

/**
 * 格式化无量纲世界距离为展示文本。
 * @param distance 世界单位距离
 */
export function formatMeasureDistance(distance: number): string {
  if (!Number.isFinite(distance) || distance < 0) return '—'
  if (distance >= COARSE_DISTANCE) return String(Math.round(distance))
  if (distance >= 1) return distance.toFixed(2).replace(/\.?0+$/, '')
  return distance.toFixed(3).replace(/\.?0+$/, '')
}

/**
 * 将测量距离转换为与展示精度一致的数值阈值；无效距离返回 null。
 * @param distance 世界单位距离
 */
export function measuredThreshold(distance: number): number | null {
  const value = Number(formatMeasureDistance(distance))
  return Number.isFinite(value) ? value : null
}

/**
 * 计算三维空间两点的直线距离；输入无效时返回 NaN。
 * @param a 起点坐标
 * @param b 终点坐标
 */
export function measureDistance(
  a: readonly [number, number, number] | null,
  b: readonly [number, number, number] | null,
): number {
  if (a === null || b === null) return Number.NaN
  if (![...a, ...b].every((value) => Number.isFinite(value))) return Number.NaN
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
}
