/** @fileoverview 勾选浏览节点到待建点位草稿的转换、编码预检与批量提交项构造。 */
import type { CollectDataType, CollectPointItemInput } from '@dt/contracts'
import type { Romanize, TreeNode } from './browseTree'
import { suggestCode } from './browseTree'
import { pointCodeProblem } from './pointCode'

/** 单条待导入点位草稿。 */
export interface ImportDraft {
  address: string
  name: string
  code: string
  /** 节点数据类型；未读取到时为 null。 */
  fieldType: CollectDataType | null
}

/**
 * 将选中的变量节点转换为待建点位草稿列表。
 * @param selected 已勾选的寻址串列表
 * @param index 寻址串到树节点的索引
 * @param taken 已被占用的点位编码集合
 * @param romanize 中文转写函数
 */
export function toDrafts(
  selected: readonly string[],
  index: ReadonlyMap<string, TreeNode>,
  taken: ReadonlySet<string>,
  romanize?: Romanize,
): ImportDraft[] {
  const drafts: ImportDraft[] = []
  const used = new Set(taken)
  for (const address of selected) {
    const node = index.get(address)
    if (node === undefined) continue
    const code = unique(suggestCode(address, romanize), used)
    if (code !== '') used.add(code)
    drafts.push({ address, name: node.name, code, fieldType: node.dataType })
  }
  return drafts
}

/**
 * 在候选编码冲突时追加序号后缀，无法生成时返回空串。
 * @param base 候选基础编码
 * @param used 已占用编码集合
 */
function unique(base: string, used: ReadonlySet<string>): string {
  if (base === '') return ''
  if (!used.has(base)) return base
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${base}_${suffix}`
    if (!used.has(candidate)) return candidate
  }
  return ''
}

/**
 * 校验全部草稿的点位编码并返回寻址串到问题说明的映射。
 * @param drafts 待校验的点位草稿列表
 * @param taken 已被占用的点位编码集合
 */
export function codeProblems(
  drafts: readonly ImportDraft[],
  taken: ReadonlySet<string>,
): Map<string, string> {
  const seen = new Map<string, number>()
  const found = new Map<string, string>()
  for (const [row, draft] of drafts.entries()) {
    const code = draft.code.trim()
    const twin = seen.get(code)
    if (twin !== undefined) found.set(draft.address, `与第 ${twin + 1} 行重复`)
    else seen.set(code, row)
    const problem = problemOf(code, taken)
    if (problem !== null) found.set(draft.address, problem)
  }
  return found
}

/**
 * 返回单个点位编码的合法性或冲突说明。
 * @param code 已去除首尾空白的点位编码
 * @param taken 已被占用的点位编码集合
 */
function problemOf(code: string, taken: ReadonlySet<string>): string | null {
  if (code === '') return '编码必填，现场的中文名推不出编码'
  const problem = pointCodeProblem(code)
  if (problem !== null) return problem
  if (taken.has(code)) return '该编码已被当前数据源中的其他点位使用'
  return null
}

/** 一批待导入点位共用的默认配置。 */
export interface BatchDefaults {
  /** 节点缺少数据类型时使用的默认类型。 */
  fallbackType: CollectDataType
  samplingIntervalMs: number
  archiveEnabled: boolean
  deadband: number
  retentionDays: number
}

/**
 * 将已校验通过的点位草稿转换为批量创建提交项。
 * @param drafts 待导入点位草稿列表
 * @param defaults 整批共用的默认设置
 */
export function toPointItems(
  drafts: readonly ImportDraft[],
  defaults: BatchDefaults,
): CollectPointItemInput[] {
  return drafts.map((draft) => ({
    code: draft.code.trim(),
    name: draft.name,
    address: draft.address,
    data_type: draft.fieldType ?? defaults.fallbackType,
    sampling_interval_ms: defaults.samplingIntervalMs,
    archive_enabled: defaults.archiveEnabled,
    deadband: defaults.archiveEnabled ? defaults.deadband : 0,
    archive_retention_days:
      defaults.archiveEnabled && defaults.retentionDays > 0
        ? defaults.retentionDays
        : null,
  }))
}
