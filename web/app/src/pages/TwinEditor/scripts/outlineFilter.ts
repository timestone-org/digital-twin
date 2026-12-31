/** @fileoverview 大纲搜索过滤与命中高亮切片计算。 */
import type {
  TwinOutlineFolderView,
  TwinOutlineRow,
  TwinOutlineSection,
  TwinSceneEntry,
} from './outlineNodes'

/** 命中文本的前、中、后三段高亮切片。 */
export interface TwinTextSlices {
  before: string
  match: string
  after: string
}

/** 大纲行及其搜索高亮信息。 */
export interface TwinOutlineRowView {
  row: TwinOutlineRow
  slices: TwinTextSlices | null
}

/** 大纲文件夹及其过滤后的子行视图。 */
export interface TwinOutlineFolderRowView {
  folder: TwinOutlineFolderView
  slices: TwinTextSlices | null
  rows: readonly TwinOutlineRowView[]
}

/** 大纲实体分组及其过滤结果与命中计数。 */
export interface TwinOutlineSectionView {
  section: TwinOutlineSection
  slices: TwinTextSlices | null
  folders: readonly TwinOutlineFolderRowView[]
  rows: readonly TwinOutlineRowView[]
  /** 搜索态为命中行数，非搜索态为分组内总数。 */
  hitCount: number
}

/** 场景入口行及其搜索高亮信息。 */
export interface TwinSceneEntryView {
  entry: TwinSceneEntry
  slices: TwinTextSlices | null
}

/** 整棵大纲的过滤视图。 */
export interface TwinOutlineView {
  active: boolean
  scene: readonly TwinSceneEntryView[]
  sections: readonly TwinOutlineSectionView[]
}

/**
 * 执行不区分大小写的包含匹配，命中时返回高亮切片，否则返回空值。
 * @param text 待匹配的原文
 * @param query 搜索词
 */
export function matchSlices(
  text: string,
  query: string,
): TwinTextSlices | null {
  if (query === '') return null
  const at = text.toLowerCase().indexOf(query.toLowerCase())
  if (at < 0) return null
  return {
    before: text.slice(0, at),
    match: text.slice(at, at + query.length),
    after: text.slice(at + query.length),
  }
}

/**
 * 判断大纲行的标识是否包含指定搜索词。
 * @param row 大纲行
 * @param query 搜索词
 */
function rowMatchesId(row: TwinOutlineRow, query: string): boolean {
  return query !== '' && row.id.toLowerCase().includes(query.toLowerCase())
}

/**
 * 过滤大纲行列表并计算标题高亮切片。
 * @param rows 待过滤的大纲行列表
 * @param query 搜索词
 * @param whole 是否因上层命中而保留全部行
 */
function filterRows(
  rows: readonly TwinOutlineRow[],
  query: string,
  whole: boolean,
): TwinOutlineRowView[] {
  return rows
    .map((row) => ({ row, slices: matchSlices(row.label, query) }))
    .filter(
      (view) => whole || view.slices !== null || rowMatchesId(view.row, query),
    )
}

/**
 * 过滤单个文件夹及其成员行；未命中时返回空值。
 * @param folder 文件夹视图
 * @param query 搜索词
 * @param wholeSection 所属分组是否已整体命中
 */
function filterFolder(
  folder: TwinOutlineFolderView,
  query: string,
  wholeSection: boolean,
): TwinOutlineFolderRowView | null {
  const slices = matchSlices(folder.label, query)
  const rows = filterRows(folder.rows, query, wholeSection || slices !== null)
  if (query !== '' && !wholeSection && slices === null && rows.length === 0) {
    return null
  }
  return { folder, slices, rows }
}

/**
 * 过滤单个实体分组及其文件夹和散行；未命中时返回空值。
 * @param section 实体分组
 * @param query 搜索词
 */
function filterSection(
  section: TwinOutlineSection,
  query: string,
): TwinOutlineSectionView | null {
  const slices = matchSlices(section.title, query)
  const whole = query === '' || slices !== null
  const folders = section.folders
    .map((folder) => filterFolder(folder, query, whole))
    .filter((view): view is TwinOutlineFolderRowView => view !== null)
  const rows = filterRows(section.rows, query, whole)
  const hitCount = folders.reduce(
    (sum, folder) => sum + folder.rows.length,
    rows.length,
  )
  if (query !== '' && !whole && hitCount === 0) return null
  return { section, slices, folders, rows, hitCount }
}

/**
 * 按搜索词过滤整棵大纲并生成高亮视图。
 * @param sections 实体分组列表
 * @param scene 场景入口列表
 * @param rawQuery 原始搜索词
 */
export function filterTwinOutline(
  sections: readonly TwinOutlineSection[],
  scene: readonly TwinSceneEntry[],
  rawQuery: string,
): TwinOutlineView {
  const query = rawQuery.trim()
  const active = query !== ''
  return {
    active,
    scene: scene
      .map((entry) => ({ entry, slices: matchSlices(entry.title, query) }))
      .filter((view) => !active || view.slices !== null),
    sections: sections
      .map((section) => filterSection(section, query))
      .filter((view): view is TwinOutlineSectionView => view !== null),
  }
}
