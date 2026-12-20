/** @fileoverview 运行参数档位与危险变更元数据、危险判定及展示格式化工具。 */
import type {
  DtIntent,
  RuntimeParamItem,
  RuntimeParamTier,
} from '@dt/contracts'

export const CONFIRM_WORD = '我已确认' // 危险变更确认词

// 生效档位的展示标签与说明
export const TIER_TEXT: Record<string, { label: string; title: string }> = {
  instant: {
    label: '即时生效',
    title:
      '无需重启服务。生效时间取决于相应任务的执行周期，采集与归档参数随采集计划下发，最长约需 30 秒。',
  },
  reconnect: {
    label: '下次重连生效',
    title: '现有设备会话仍使用原值。断开并重新连接设备后，新值生效。',
  },
  restart: { label: '需重启进程', title: '本项在进程启动时读取一次' },
}

// 危险变更方向的确认提示文案
export const DANGER_TEXT: Record<string, string> = {
  off: '关闭后，对应任务将停止执行，系统不会因此发出告警。',
  on: '启用后系统将按清理策略删除数据，已删除的记录无法恢复。',
  decrease: '降低此值可能导致更多数据被丢弃或删除，且无法恢复。',
}

/**
 * 判断参数变更是否属于该项的危险方向。
 * @param danger 登记的危险方向
 * @param from 变更前的有效值
 * @param next 变更后的目标值
 */
export function isDangerousChange(
  danger: string | null,
  from: number | boolean | string,
  next: number | boolean | string,
): boolean {
  if (from === next) return false
  if (danger === 'off') return Boolean(from) && !next
  if (danger === 'on') return !from && Boolean(next)
  if (danger === 'decrease') return Number(next) < Number(from)
  return false
}

/**
 * 格式化运行参数的展示文本。
 * @param value 运行参数值
 */
export function formatRuntimeParamValue(
  value: number | boolean | string | null,
): string {
  if (value === null) return '—'
  if (typeof value === 'boolean') return value ? '开' : '关'
  const text = String(value)
  return text === '' ? '空' : text
}

/**
 * 获取生效档位对应的语义标签色调。
 * @param tier 参数生效档位
 */
export function tierIntent(tier: RuntimeParamTier): DtIntent {
  return tier === 'instant' ? 'success' : 'warning'
}

/**
 * 格式化已覆盖参数的改动来源文本；未覆盖时返回 null。
 * @param item 运行参数项
 */
export function formatParamAudit(item: RuntimeParamItem): string | null {
  if (!item.overridden) return null
  const prev = formatRuntimeParamValue(item.previousValue)
  const suffix = item.previousValue !== null && item.unit ? ` ${item.unit}` : ''
  if (item.updatedByName)
    return `由 ${item.updatedByName} 改自 ${prev}${suffix}`
  return `修改者未知 · 原值 ${prev}${suffix}`
}

/** 环境变量名按下划线切分后的展示片段。 */
export interface EnvNameSegment {
  key: string
  text: string
  hasBreak: boolean
}

/**
 * 按下划线边界切分环境变量名，便于窄列在语义边界自然断行而不改变原文字符。
 * @param envName 环境变量名
 */
export function splitEnvNameSegments(envName: string): EnvNameSegment[] {
  const parts = envName.split('_')
  return parts.map((part, index) => {
    const hasBreak = index < parts.length - 1
    const text = hasBreak ? `${part}_` : part
    return { key: `${index}-${text}`, text, hasBreak }
  })
}
