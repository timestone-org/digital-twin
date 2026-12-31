/**
 * @fileoverview 2D 孪生样式包的导入与导出逻辑，负责序列化、版本校验、
 * 冲突策略处理及样式合并。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_CONFIG_VERSION,
  TWIN_2D_EDGE_PRESETS,
  isRecord,
  normalizeEdgeStyles,
  normalizeNodeStyles,
  toArray,
  toFiniteNumber,
} from '@dt/twin2d'
import type { Twin2dConfig, Twin2dEdgeStyle, Twin2dNodeStyle } from '@dt/twin2d'

import { freshTwin2dId, newTwin2dId } from './nodeOps'
import type { Twin2dIdFactory } from './nodeOps'

export const TWIN_2D_STYLE_PACKAGE_VERSION = TWIN_2D_CONFIG_VERSION // 样式包格式版本号

/** 样式包数据结构。 */
export interface Twin2dStylePackage {
  version: number
  styles: readonly Twin2dNodeStyle[]
  edgeStyles: readonly Twin2dEdgeStyle[]
}

export const TWIN_2D_IMPORT_MODES = ['rename', 'overwrite', 'skip'] as const // 导入冲突处理策略列表

/** 导入样式 ID 冲突时的处理策略。 */
export type Twin2dImportMode = (typeof TWIN_2D_IMPORT_MODES)[number]

/** 单条样式 ID 的重命名记录。 */
export interface Twin2dIdRename {
  from: string
  to: string
}

/** 单类样式的导入统计结果。 */
export interface Twin2dImportReport {
  /** 新增的样式 ID 列表。 */
  added: readonly string[]
  /** 冲突后重命名的记录列表。 */
  renamed: readonly Twin2dIdRename[]
  /** 冲突后覆盖的样式 ID 列表。 */
  overwritten: readonly string[]
  /** 冲突后跳过的样式 ID 列表。 */
  skipped: readonly string[]
}

/** 样式包导入结果。 */
export interface Twin2dImportResult {
  config: Twin2dConfig
  styles: Twin2dImportReport
  edgeStyles: Twin2dImportReport
}

/** 样式包文本解析结果。 */
export type Twin2dPackageRead =
  | {
      ok: true
      pkg: Twin2dStylePackage
      /** 解析时丢弃的无效或重复条目总数。 */
      dropped: number
    }
  | { ok: false; reason: string }

const FIRST_VERSION = 1 // 最早支持的样式包版本号

/** 样式合并操作参数。 */
interface Twin2dMerge<T extends { id: string }> {
  existing: readonly T[]
  incoming: readonly T[]
  /** 视为冲突的内置样式 ID 集合。 */
  builtinIds: ReadonlySet<string>
  mode: Twin2dImportMode
  /** 生成重命名副本的函数。 */
  rename: (item: T, id: string) => T
  makeId: Twin2dIdFactory
}

/** 样式合并过程的累积状态。 */
interface Twin2dMergeState<T> {
  list: readonly T[]
  taken: Set<string>
  added: string[]
  renamed: Twin2dIdRename[]
  overwritten: string[]
  skipped: string[]
}

/**
 * 按冲突策略将单条样式并入合并状态。
 * @param state 当前合并状态
 * @param item 待并入样式
 * @param input 合并参数
 */
function takeOne<T extends { id: string }>(
  state: Twin2dMergeState<T>,
  item: T,
  input: Twin2dMerge<T>,
): void {
  if (!state.taken.has(item.id)) {
    state.taken.add(item.id)
    state.list = [...state.list, item]
    state.added.push(item.id)
    return
  }
  if (input.mode === 'skip') {
    state.skipped.push(item.id)
    return
  }
  if (input.mode === 'overwrite') {
    const exists = state.list.some((row) => row.id === item.id)
    state.list = exists
      ? state.list.map((row) => (row.id === item.id ? item : row))
      : [...state.list, item]
    state.overwritten.push(item.id)
    return
  }
  const id = freshTwin2dId(item.id, state.taken, input.makeId)
  state.taken.add(id)
  state.list = [...state.list, input.rename(item, id)]
  state.added.push(id)
  state.renamed.push({ from: item.id, to: id })
}

/**
 * 将一批样式并入现有列表并返回统计结果。
 * @param input 合并参数
 */
function mergeInto<T extends { id: string }>(
  input: Twin2dMerge<T>,
): { list: readonly T[]; report: Twin2dImportReport } {
  const state: Twin2dMergeState<T> = {
    list: input.existing,
    taken: new Set([
      ...input.existing.map((item) => item.id),
      ...input.builtinIds,
    ]),
    added: [],
    renamed: [],
    overwritten: [],
    skipped: [],
  }
  for (const item of input.incoming) takeOne(state, item, input)
  return {
    list: state.list,
    report: {
      added: state.added,
      renamed: state.renamed,
      overwritten: state.overwritten,
      skipped: state.skipped,
    },
  }
}

/**
 * 构建用于导出的样式包对象。
 * @param styles 待导出的节点样式列表
 * @param edgeStyles 待导出的连线样式列表
 */
export function exportTwin2dStylePackage(
  styles: readonly Twin2dNodeStyle[],
  edgeStyles: readonly Twin2dEdgeStyle[],
): Twin2dStylePackage {
  return {
    version: TWIN_2D_STYLE_PACKAGE_VERSION,
    styles: [...styles],
    edgeStyles: [...edgeStyles],
  }
}

/**
 * 将样式包序列化为 JSON 文本。
 * @param pkg 样式包对象
 */
export function twin2dStylePackageText(pkg: Twin2dStylePackage): string {
  return JSON.stringify(pkg, null, 2)
}

/**
 * 判断未知值是否为数组。
 * @param value 待检查的值
 */
function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value)
}

/**
 * 将 JSON 文本解析为普通对象，失败时返回 null。
 * @param text JSON 文本
 */
function parseObject(text: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : null
  } catch {
    return null
  }
}

/**
 * 校验样式包版本号，合法返回 null，否则返回错误提示。
 * @param raw 原始版本号字段值
 */
function versionReason(raw: unknown): string | null {
  const version = toFiniteNumber(raw)
  if (
    version === null ||
    !Number.isInteger(version) ||
    version < FIRST_VERSION
  ) {
    return 'JSON 文件缺少版本号（version），请确认文件为本系统导出的样式包。'
  }
  if (version > TWIN_2D_STYLE_PACKAGE_VERSION) {
    return `样式包版本为 ${version}，当前编辑器最高支持版本 ${TWIN_2D_STYLE_PACKAGE_VERSION}。请升级编辑器后重新导入。`
  }
  return null
}

/**
 * 解析并校验样式包 JSON 文本。
 * @param text 样式包 JSON 文本
 */
export function readTwin2dStylePackage(text: string): Twin2dPackageRead {
  const source = parseObject(text)
  if (source === null) {
    return { ok: false, reason: '这不是一份能解析的 JSON 对象。' }
  }
  const reason = versionReason(source['version'])
  if (reason !== null) return { ok: false, reason }
  const rawStyles = source['styles']
  const rawEdgeStyles = source['edgeStyles']
  if (!isList(rawStyles) && !isList(rawEdgeStyles)) {
    return {
      ok: false,
      reason:
        'JSON 文件缺少样式定义，请提供包含 styles 或 edgeStyles 的样式包。',
    }
  }
  const styles = normalizeNodeStyles(rawStyles)
  const edgeStyles = normalizeEdgeStyles(rawEdgeStyles)
  const seen = toArray(rawStyles).length + toArray(rawEdgeStyles).length
  return {
    ok: true,
    pkg: { version: TWIN_2D_STYLE_PACKAGE_VERSION, styles, edgeStyles },
    dropped: seen - styles.length - edgeStyles.length,
  }
}

/**
 * 将已解析的样式包合并到当前配置中。
 * @param config 当前配置
 * @param pkg 已解析的样式包
 * @param mode ID 冲突处理策略，默认重命名并存
 * @param makeId 可选 ID 生成函数
 */
export function importTwin2dStyles(
  config: Twin2dConfig,
  pkg: Twin2dStylePackage,
  mode: Twin2dImportMode = 'rename',
  makeId: Twin2dIdFactory = newTwin2dId,
): Twin2dImportResult {
  const usedNodeBuiltins = new Set(
    config.nodes
      .map((node) => node.styleId)
      .filter((id) => TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(id)),
  )
  const usedEdgeBuiltins = new Set(
    config.edges
      .map((edge) => edge.styleId)
      .filter((id) => TWIN_2D_EDGE_PRESETS.some((style) => style.id === id)),
  )
  const nodes = mergeInto<Twin2dNodeStyle>({
    existing: config.styles,
    incoming: pkg.styles,
    builtinIds: usedNodeBuiltins,
    mode,
    rename: (style, id) => ({ ...style, id }),
    makeId,
  })
  const edges = mergeInto<Twin2dEdgeStyle>({
    existing: config.edgeStyles,
    incoming: pkg.edgeStyles,
    builtinIds: usedEdgeBuiltins,
    mode,
    rename: (style, id) => ({ ...style, id }),
    makeId,
  })
  const still = nodes.list === config.styles && edges.list === config.edgeStyles
  return {
    config: still
      ? config
      : { ...config, styles: nodes.list, edgeStyles: edges.list },
    styles: nodes.report,
    edgeStyles: edges.report,
  }
}

/**
 * 读取选中文件的文本内容，失败时返回 null。
 * @param file 目标文件对象
 */
export async function twin2dFileText(file: File): Promise<string | null> {
  try {
    return await file.text()
  } catch {
    return null
  }
}
