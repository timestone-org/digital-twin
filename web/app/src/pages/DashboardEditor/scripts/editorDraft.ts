/**
 * @fileoverview 编辑器本地自动草稿的读写与清理工具，用于在异常退出后恢复未保存的布局与元数据，
 * 并在服务端版本更新后自动失效旧草稿。
 */
import type { DashboardNodePayload } from '@dt/contracts'

import type { EditorMetaDraft } from './useEditorMeta'

const PREFIX = 'dt.editor.draft.' // 草稿存储键前缀
const DRAFT_VERSION = 2 // 草稿结构版本号
export const DRAFT_INTERVAL_MS = 10_000 // 自动落盘时间间隔（毫秒）

/** 可持久化保存的编辑器元数据草稿类型。 */
export type StoredEditorMeta = Omit<EditorMetaDraft, 'themeJson'> & {
  themeJson?: Record<string, unknown>
}

/** 编辑器本地自动草稿数据结构。 */
export interface EditorDraft {
  version: typeof DRAFT_VERSION
  /** 草稿基于的服务端版本时刻；与当前载荷不一致即失效。 */
  basedOnUpdatedAt: string
  nodes: DashboardNodePayload[]
  /** 元数据轴的草稿；写草稿那刻元数据还没加载出来时为 null。 */
  meta: StoredEditorMeta | null
}

/**
 * 生成指定大屏对应的草稿存储键。
 * @param dashboardId 大屏 id
 */
function keyOf(dashboardId: string): string {
  return `${PREFIX}${dashboardId}`
}

/**
 * 写入指定大屏的本地自动草稿；写入失败时静默忽略。
 * @param dashboardId 大屏 id
 * @param basedOnUpdatedAt 草稿所基于的服务端更新时间
 * @param nodes 节点列表快照
 * @param meta 元数据草稿或 null
 */
export function writeDraft(
  dashboardId: string,
  basedOnUpdatedAt: string,
  nodes: readonly DashboardNodePayload[],
  meta: EditorMetaDraft | null,
): void {
  try {
    localStorage.setItem(
      keyOf(dashboardId),
      JSON.stringify({
        version: DRAFT_VERSION,
        basedOnUpdatedAt,
        nodes: [...nodes],
        meta,
      } satisfies EditorDraft),
    )
    // eslint-disable-next-line no-empty
  } catch {}
}

/**
 * 判断未知值是否为普通对象字典。
 * @param value 待校验值
 */
function isJsonBag(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 校验未知值是否符合可存储的元数据草稿结构。
 * @param value 待校验值
 */
function isDraftMeta(value: unknown): value is StoredEditorMeta {
  if (typeof value !== 'object' || value === null) return false
  const shape = value as Partial<StoredEditorMeta>
  return (
    typeof shape.name === 'string' &&
    (shape.description === null || typeof shape.description === 'string') &&
    typeof shape.designWidth === 'number' &&
    typeof shape.designHeight === 'number' &&
    isJsonBag(shape.chromeJson) &&
    (shape.themeJson === undefined || isJsonBag(shape.themeJson))
  )
}

/**
 * 校验未知值是否符合当前版本的编辑器草稿结构。
 * @param value 待校验值
 */
function isDraft(value: unknown): value is EditorDraft {
  if (typeof value !== 'object' || value === null) return false
  const shape = value as Partial<EditorDraft>
  return (
    shape.version === DRAFT_VERSION &&
    typeof shape.basedOnUpdatedAt === 'string' &&
    Array.isArray(shape.nodes) &&
    (shape.meta === null || isDraftMeta(shape.meta))
  )
}

/**
 * 读取指定大屏的有效草稿；结构不符、版本不匹配或已过期时清理并返回 null。
 * @param dashboardId 大屏 id
 * @param currentUpdatedAt 当前服务端更新时间
 */
export function readDraft(
  dashboardId: string,
  currentUpdatedAt: string,
): EditorDraft | null {
  try {
    const raw = localStorage.getItem(keyOf(dashboardId))
    if (raw === null) return null
    const parsed: unknown = JSON.parse(raw)
    if (!isDraft(parsed) || parsed.basedOnUpdatedAt !== currentUpdatedAt) {
      clearDraft(dashboardId)
      return null
    }
    return parsed
  } catch {
    clearDraft(dashboardId)
    return null
  }
}

/**
 * 清除指定大屏的本地自动草稿。
 * @param dashboardId 大屏 id
 */
export function clearDraft(dashboardId: string): void {
  try {
    localStorage.removeItem(keyOf(dashboardId))
    // eslint-disable-next-line no-empty
  } catch {}
}
