/**
 * @fileoverview 运行参数的档位/危险方向文案、危险判定与展示格式化。
 *
 * ⚠ 危险判定与后端 `is_dangerous_change` 同口径：危险性挂在**变更方向**上，
 * 安全方向不弹确认——每次都弹，用户会训练出无脑点确认的肌肉记忆。
 */
import type {
  DtIntent,
  RuntimeParamItem,
  RuntimeParamTier,
} from '@dt/contracts'

/** 用户必须原样输入的确认词。取一个不会下意识打出来的短句。 */
export const CONFIRM_WORD = '我已确认'

/** 生效档位的徽标文案。三档必须彼此可区分。 */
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

/**
 * 危险方向的确认提示。
 * ⚠ `on` 与 `off` 是**相反**的两侧，同为开关不等于同一个方向：采集类开关关掉
 * 才危险，清理类开关打开才危险。少一条的表现是那一项静默不弹确认，且提示语
 * 渲染成 `undefined`。
 */
export const DANGER_TEXT: Record<string, string> = {
  off: '关闭后，对应任务将停止执行，系统不会因此发出告警。',
  on: '启用后系统将按清理策略删除数据，已删除的记录无法恢复。',
  decrease: '降低此值可能导致更多数据被丢弃或删除，且无法恢复。',
}

/**
 * 这次改动是否落在该项的危险方向上。
 * @param danger 登记的危险方向
 * @param from 改动前的有效值
 * @param next 要写入的值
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

/** 统一格式化运行参数的展示值，保持列表与编辑弹窗布尔和空串口径一致。 */
export function formatRuntimeParamValue(
  value: number | boolean | string | null,
): string {
  if (value === null) return '—'
  if (typeof value === 'boolean') return value ? '开' : '关'
  const text = String(value)
  return text === '' ? '空' : text
}

/** 生效档位对应的语义标签色：即时为成功态，重连与重启均提醒用户仍有后续步骤。 */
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
