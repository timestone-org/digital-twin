/** @fileoverview 知识库对话工具步骤的归并分组与展示文案转换。 */
import type { ChatEntry } from '@/features/ai/conversationLog'
import { toolOutputSummary } from '@/features/ai/stepPreview'
import type { RunnerStep } from '@/features/ai/turnRunner'

// 内部工具标识到展示动作名的映射
const TOOL_TITLE_MAP: readonly (readonly [RegExp, string])[] = [
  [/\bskills\.load\b/i, '加载操作指引'],
  [/\bkb\.list_bases\b/i, '查看知识库列表'],
  [/\bkb\.search\b/i, '检索知识库内容'],
  [/\bkb\.read_chunk\b/i, '阅读文档片段'],
  [/\bkb\.list_documents\b/i, '查看知识库文档'],
  [/\bcollect\.search_points\b/i, '检索采集点位'],
  [/\bcollect\.query_history\b/i, '查询点位历史数据'],
  [/\bcollect\.read_(?:live|point|values?)\b/i, '读取实时点位'],
  [/\bcollect\.list_sources\b/i, '查看数据源列表'],
  [/\banalysis\.compute\b/i, '执行数据分析计算'],
  [/\bdiagram\.render\b/i, '绘制流程图'],
  [/\bchart\.render\b/i, '生成数据图表'],
]

// 需过滤的纯调试摘要匹配规则
const NOISE_SUMMARY_RE =
  /^(?:ok\s*:\s*true|note\s*:\s*""?|success\s*:\s*true)$/i

/**
 * 转换单个步骤的标题与摘要为面向用户的展示文案。
 * @param step 待处理的步骤记录
 */
export function humanizeStep(step: RunnerStep): RunnerStep {
  let title = step.title
  for (const [pattern, label] of TOOL_TITLE_MAP) {
    if (pattern.test(title)) {
      title = label
      break
    }
  }
  const rawSummary = step.displaySummary ?? toolOutputSummary(step.output)
  const cleanedSummary =
    rawSummary === null || NOISE_SUMMARY_RE.test(rawSummary.trim())
      ? undefined
      : rawSummary.trim()
  const next: RunnerStep = { ...step, title }
  if (cleanedSummary === undefined) {
    delete next.displaySummary
  } else {
    next.displaySummary = cleanedSummary
  }
  return next
}

/**
 * 为一组归并步骤生成单行进度或结果摘要。
 * @param steps 归并后的步骤列表
 */
export function summarizeStepGroup(steps: readonly RunnerStep[]): string {
  const count = steps.length
  const running = steps.some(
    (one) => one.state === 'running' || one.state === 'awaiting_client',
  )
  const failed = steps.filter((one) => one.state === 'failed').length
  const hasKb = steps.some((one) => /\bkb\./i.test(one.title))

  if (running) {
    const done = steps.filter((one) => one.state === 'succeeded').length
    return hasKb
      ? `正在检索知识库（已完成 ${done}/${count} 步）…`
      : `正在处理步骤（已完成 ${done}/${count} 步）…`
  }
  if (failed > 0) {
    return `执行过程中有 ${failed} 步未成功（共 ${count} 步）`
  }
  if (count === 1) {
    const first = steps[0]
    return first === undefined ? '已完成处理' : humanizeStep(first).title
  }
  return hasKb
    ? `已完成知识库检索 · 共 ${count} 步`
    : `已完成分析与检索 · 共 ${count} 步`
}

/** 步骤归并后的时间线条目与分组映射。 */
export interface StepGroupResult {
  /** 供时间线展示的条目列表。 */
  entries: ChatEntry[]
  /** 条目标识到对应步骤列表的映射。 */
  groups: Map<string, RunnerStep[]>
}

/**
 * 将连续的可折叠工具步骤归并成展开分组，保留实时点位卡片独立展示。
 * @param entries 经实时卡片归组后的条目列表
 * @param liveCardEntryIds 实时点位卡片对应的条目标识集合
 */
export function groupChatSteps(
  entries: readonly ChatEntry[],
  liveCardEntryIds: ReadonlySet<string>,
): StepGroupResult {
  const visible: ChatEntry[] = []
  const groups = new Map<string, RunnerStep[]>()
  let currentGroup: RunnerStep[] | null = null

  for (const entry of entries) {
    const isFoldableStep =
      entry.step !== undefined && !liveCardEntryIds.has(entry.id)
    if (!isFoldableStep || entry.step === undefined) {
      currentGroup = null
      visible.push(entry)
      continue
    }
    if (currentGroup === null) {
      currentGroup = [entry.step]
      groups.set(entry.id, currentGroup)
      visible.push(entry)
    } else {
      currentGroup.push(entry.step)
    }
  }
  return { entries: visible, groups }
}
