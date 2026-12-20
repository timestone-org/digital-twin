/** @fileoverview 信息牌多状态配置的归一化、两态兼容与精确值匹配。 */
import { oneOf } from './normalizeShared'
import { isRecord, trimmedString } from './sanitize'
import { TWIN_PANEL_STATE_TONES } from './types'
import type {
  TwinPanelFieldKind,
  TwinPanelState,
  TwinPanelStateItem,
  TwinPanelStateTone,
} from './types'

// 默认两态状态映射配置
export const DEFAULT_PANEL_STATE: Readonly<TwinPanelState> = {
  onValue: '1',
  offValue: '0',
  onLabel: '开启',
  offLabel: '关闭',
  unknownLabel: '未知',
  onTone: 'success',
  offTone: 'neutral',
}

/** 单次状态读数的匹配结果。 */
export interface PanelStateReading {
  state: 'on' | 'off' | 'matched' | 'unknown'
  label: string
  tone: TwinPanelStateTone
}

/**
 * 判断字段画法是否展示状态映射。
 * @param kind 字段画法
 */
export function panelKindUsesState(kind: TwinPanelFieldKind): boolean {
  return kind === 'status' || kind === 'switch'
}

/**
 * 将原始状态值规范化为编码文本。
 * @param raw 原始状态值
 * @param fallback 无法解析时的缺省编码
 */
function stateCode(raw: unknown, fallback: string): string {
  if (typeof raw === 'string') return raw.trim()
  if (typeof raw === 'boolean') return String(raw)
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  return fallback
}

/**
 * 归一化状态列表与两态文案。
 * @param raw 原始状态配置
 */
export function normalizePanelState(raw: unknown): TwinPanelState {
  const source = isRecord(raw) ? raw : {}
  return {
    onValue: stateCode(source.onValue, DEFAULT_PANEL_STATE.onValue),
    offValue: stateCode(source.offValue, DEFAULT_PANEL_STATE.offValue),
    onLabel: trimmedString(source.onLabel) || DEFAULT_PANEL_STATE.onLabel,
    offLabel: trimmedString(source.offLabel) || DEFAULT_PANEL_STATE.offLabel,
    unknownLabel:
      trimmedString(source.unknownLabel) || DEFAULT_PANEL_STATE.unknownLabel,
    onTone: oneOf(
      source.onTone,
      TWIN_PANEL_STATE_TONES,
      DEFAULT_PANEL_STATE.onTone,
    ),
    offTone: oneOf(
      source.offTone,
      TWIN_PANEL_STATE_TONES,
      DEFAULT_PANEL_STATE.offTone,
    ),
    ...(Array.isArray(source.states)
      ? { states: normalizeStateItems(source.states) }
      : {}),
  }
}

/**
 * 归一化显式状态项列表并保证项标识唯一。
 * @param items 原始状态项数组
 */
function normalizeStateItems(items: unknown[]): TwinPanelStateItem[] {
  const taken = new Set<string>()
  return items.flatMap((item, index) => {
    if (!isRecord(item)) return []
    let id = trimmedString(item.id) || `state-${index + 1}`
    let serial = index + 1
    while (taken.has(id)) id = `state-${++serial}`
    taken.add(id)
    return [
      {
        id,
        value: stateCode(item.value, ''),
        label: trimmedString(item.label) || `状态 ${index + 1}`,
        tone: oneOf(item.tone, TWIN_PANEL_STATE_TONES, 'neutral'),
      },
    ]
  })
}

/**
 * 获取状态项列表；未配置显式列表时按两态映射展开。
 * @param config 状态映射配置
 */
export function panelStateItems(
  config: TwinPanelState | undefined,
): readonly TwinPanelStateItem[] {
  const state = config ?? DEFAULT_PANEL_STATE
  return (
    state.states ?? [
      {
        id: 'on',
        value: state.onValue,
        label: state.onLabel,
        tone: state.onTone,
      },
      {
        id: 'off',
        value: state.offValue,
        label: state.offLabel,
        tone: state.offTone,
      },
    ]
  )
}

/**
 * 生成用于精确相等比较的状态编码键。
 * @param raw 原始状态值
 */
function valueKey(raw: unknown): string | null {
  const text = stateCode(raw, '')
  if (text === '') return null
  if (text.toLowerCase() === 'true') return '1'
  if (text.toLowerCase() === 'false') return '0'
  return numericKey(text)
}

/**
 * 规范化数值文本的符号与前导、末尾零。
 * @param text 状态编码文本
 */
function numericKey(text: string): string {
  const numeric = /^([+-]?)(\d+)(?:\.(\d+))?$/.exec(text)
  if (numeric === null) return text
  const integer = (numeric[2] ?? '').replace(/^0+(?=\d)/, '')
  const fraction = (numeric[3] ?? '').replace(/0+$/, '')
  const sign =
    numeric[1] === '-' && (integer !== '0' || fraction !== '') ? '-' : ''
  return `${sign}${integer}${fraction === '' ? '' : `.${fraction}`}`
}

/**
 * 判断状态配置是否存在空列表、空编码或重复编码冲突。
 * @param config 状态映射配置
 */
export function panelStateValuesConflict(config: TwinPanelState): boolean {
  const items = panelStateItems(config)
  const seen = new Set<string>()
  if (items.length === 0) return true
  return items.some((item) => {
    const key = valueKey(item.value)
    if (key === null || seen.has(key)) return true
    seen.add(key)
    return false
  })
}

/**
 * 按显式编码匹配读数状态；无唯一命中时返回未知状态。
 * @param config 状态映射配置
 * @param value 实时读数
 */
export function panelFieldState(
  config: TwinPanelState | undefined,
  value: unknown,
): PanelStateReading {
  const state = config ?? DEFAULT_PANEL_STATE
  const key = valueKey(value)
  if (key !== null && !panelStateValuesConflict(state)) {
    const item = panelStateItems(state).find(
      (item) => key === valueKey(item.value),
    )
    if (item !== undefined) {
      return {
        state: item.id === 'on' || item.id === 'off' ? item.id : 'matched',
        label: item.label,
        tone: item.tone,
      }
    }
  }
  return { state: 'unknown', label: state.unknownLabel, tone: 'neutral' }
}
