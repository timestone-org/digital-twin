/** @fileoverview 将 2D 孪生连线的活跃状态与流向原始值归一化为布尔运行态。 */

// 判定为活跃或通电状态的字符串词表
const TRUTHY = new Set([
  '1',
  'true',
  'on',
  'open',
  'run',
  'running',
  'active',
  'enable',
  'enabled',
  'yes',
  'y',
])

// 判定为非活跃或断电状态的字符串词表
const FALSY = new Set([
  '0',
  'false',
  'off',
  'close',
  'closed',
  'stop',
  'stopped',
  'inactive',
  'disable',
  'disabled',
  'no',
  'n',
])

// 判定为反向流动的字符串词表
const REVERSE_WORDS = new Set([
  'reverse',
  'reversed',
  'backward',
  'back',
  'rev',
  'ccw',
  'left',
  '反向',
  '逆向',
])

// 判定为正向流动的字符串词表
const FORWARD_WORDS = new Set([
  'forward',
  'forwards',
  'normal',
  'front',
  'fwd',
  'cw',
  'right',
  '正向',
  '顺向',
])

/**
 * 将原始读数归一化为布尔值，无法识别时返回回退值。
 * @param raw 原始点位值
 * @param fallback 空值或无法识别时的回退值
 */
export function boolFromValue(raw: unknown, fallback: boolean): boolean {
  if (typeof raw === 'boolean') return raw
  if (typeof raw === 'number') return raw !== 0
  if (typeof raw !== 'string') return fallback
  const word = raw.trim().toLowerCase()
  if (word === '') return fallback
  if (TRUTHY.has(word)) return true
  if (FALSY.has(word)) return false
  return fallback
}

/**
 * 判断原始流向读数是否表示反向流动。
 * @param raw 流向子槽原始值
 */
export function reverseFromValue(raw: unknown): boolean {
  if (typeof raw === 'boolean') return false
  if (typeof raw === 'number') return raw < 0
  if (typeof raw !== 'string') return false
  const word = raw.trim().toLowerCase()
  if (word === '') return false
  const parsed = Number(word)
  if (!Number.isNaN(parsed)) return parsed < 0
  if (REVERSE_WORDS.has(word)) return true
  if (FORWARD_WORDS.has(word)) return false
  return false
}
