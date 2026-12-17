/**
 * @fileoverview 知识库对话的步骤折叠与自然语言化：把连续多张原始工具调用卡
 * 合并成一条可展开的过程摘要，隐藏内部函数名与 `ok: true` / `note: ""` 等调试噪声。
 */
import type { ChatEntry } from '@/features/ai/conversationLog'
import { toolOutputSummary } from '@/features/ai/stepPreview'
import type { RunnerStep } from '@/features/ai/turnRunner'

/** 内部工具前缀或全名 → 面向业务用户的自然语言动作名。 */
const TOOL_TITLE_MAP: readonly (readonly [RegExp, string])[] = [
  [/\bskills\.load\b/i, '加载操作指引'],
  [/\bkb\.list_bases\b/i, '查看知识库列表'],
  [/\bkb\.search\b/i, '检索知识库内容'],
  [/\bkb\.read_chunk\b/i, '阅读文档片段'],
  [/\bkb\.list_documents\b/i, '查看知识库文档'],
  [/\bcollect\.search_points\b/i, '检索采集点位'],
  [/\bcollect\.read_(?:live|point|values?)\b/i, '读取实时点位'],
  [/\bcollect\.list_sources\b/i, '查看数据源列表'],
]

/** 过滤纯调试性质的摘要文本，避免 `ok: true` / `note: ""` 暴露在界面上。 */
const NOISE_SUMMARY_RE =
  /^(?:ok\s*:\s*true|note\s*:\s*""?|success\s*:\s*true)$/i

/** 把单步的标题和摘要转成自然语言，不改动原始 RunnerStep 对象。 */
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

/** 为一组折叠步骤生成一行自然语言过程摘要。 */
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

export interface StepGroupResult {
  /** 喂给 AiTimeline 的条目列表：连续非实时卡片步骤只保留首条作锚点。 */
  entries: ChatEntry[]
  /** 锚点 entryId → 该段连续步骤的完整列表。 */
  groups: Map<string, RunnerStep[]>
}

/**
 * 把时间线里连续的非实时卡片工具步骤归并成可折叠分组，保留实时点位卡片直出。
 * @param entries 经 `liveCardRows` 处理后的条目列表
 * @param liveCardEntryIds 属于实时点位卡片行的条目 id 集合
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
