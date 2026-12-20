/** @fileoverview 设备运行状态值归一化与中文标签映射工具。 */
import { readEnum } from './config'

// 设备运行状态枚举值列表
export const DEVICE_STATUSES = [
  'running',
  'standby',
  'alarm',
  'offline',
  'unknown',
] as const
/** 设备运行状态类型。 */
export type DeviceStatus = (typeof DEVICE_STATUSES)[number]

// 数值到设备状态的映射表
const NUMERIC_STATUSES: Record<number, DeviceStatus> = {
  0: 'offline',
  1: 'running',
  2: 'standby',
  3: 'alarm',
}

// 归一化状态词到设备状态的映射表
const STATUS_WORDS: Readonly<Record<string, DeviceStatus>> = {
  running: 'running',
  run: 'running',
  on: 'running',
  ok: 'running',
  normal: 'running',
  good: 'running',
  '1': 'running',
  true: 'running',
  standby: 'standby',
  idle: 'standby',
  warning: 'standby',
  warn: 'standby',
  uncertain: 'standby',
  degraded: 'standby',
  '2': 'standby',
  alarm: 'alarm',
  alert: 'alarm',
  fault: 'alarm',
  error: 'alarm',
  bad: 'alarm',
  critical: 'alarm',
  '3': 'alarm',
  offline: 'offline',
  off: 'offline',
  down: 'offline',
  disconnected: 'offline',
  '0': 'offline',
  false: 'offline',
}

/**
 * 将点位原始值映射为设备状态，缺失值恒返回 unknown。
 * @param raw 点位原始值
 * @param fallback 非缺失且未识别时的回退状态
 */
export function toDeviceStatus(
  raw: unknown,
  fallback: DeviceStatus = 'unknown',
): DeviceStatus {
  if (raw == null) return 'unknown'
  if (typeof raw === 'number') return NUMERIC_STATUSES[raw] ?? fallback
  if (typeof raw === 'string') {
    const key = raw.trim().toLowerCase()
    const word = Object.hasOwn(STATUS_WORDS, key)
      ? STATUS_WORDS[key]
      : undefined
    if (word !== undefined) return word
  }
  return readEnum(raw, DEVICE_STATUSES, fallback)
}

// 设备状态中文标签映射表
export const STATUS_LABEL: Record<DeviceStatus, string> = {
  running: '运行',
  standby: '待机',
  alarm: '报警',
  offline: '离线',
  unknown: '无数据',
}
