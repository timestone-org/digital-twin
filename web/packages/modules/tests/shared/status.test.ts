/**
 * @fileoverview 设备状态归一化映射与状态标签文本的契约测试。
 */
import { describe, expect, it } from 'vitest'

import {
  DEVICE_STATUSES,
  STATUS_LABEL,
  toDeviceStatus,
} from '../../src/shared/status'

/** 校验设备状态归一化函数的各类输入映射。 */
describe('toDeviceStatus', () => {
  /** 验证原型链属性名不会命中词表并归为 unknown。 */
  it('撞上原型链上的键名时按认不出处理', () => {
    expect(toDeviceStatus('constructor')).toBe('unknown')
    expect(toDeviceStatus('__proto__')).toBe('unknown')
    expect(toDeviceStatus('valueOf')).toBe('unknown')
  })

  /** 验证 null 与 undefined 恒返回 unknown 且不受 fallback 影响。 */
  it('缺值恒为 unknown，fallback 也顶不掉', () => {
    expect(toDeviceStatus(null)).toBe('unknown')
    expect(toDeviceStatus(undefined)).toBe('unknown')
    expect(toDeviceStatus(null, 'running')).toBe('unknown')
  })

  /** 验证标准状态枚举字符串原样返回。 */
  it('名单内的字符串原样取回', () => {
    for (const status of DEVICE_STATUSES) {
      expect(toDeviceStatus(status)).toBe(status)
    }
  })

  /** 验证未识别字符串使用回落状态。 */
  it('名单外的字符串走回落', () => {
    expect(toDeviceStatus('bogus')).toBe('unknown')
    expect(toDeviceStatus('bogus', 'offline')).toBe('offline')
  })

  /** 验证受支持的数值编码映射为对应设备状态。 */
  it('数值走兜底映射', () => {
    expect(toDeviceStatus(0)).toBe('offline')
    expect(toDeviceStatus(1)).toBe('running')
    expect(toDeviceStatus(2)).toBe('standby')
    expect(toDeviceStatus(3)).toBe('alarm')
  })

  /** 验证未定义的数值编码使用回落状态。 */
  it('映射外的数值走回落', () => {
    expect(toDeviceStatus(4)).toBe('unknown')
    expect(toDeviceStatus(99, 'offline')).toBe('offline')
  })

  /** 验证非字符串与非数值输入使用回落状态。 */
  it('其它类型走回落', () => {
    expect(toDeviceStatus(true)).toBe('unknown')
    expect(toDeviceStatus({})).toBe('unknown')
    expect(toDeviceStatus([], 'standby')).toBe('standby')
  })
})

/** 校验现场同义词表到标准设备状态的归一化规则。 */
describe('toDeviceStatus 的现场词表', () => {
  /** 验证各类现场状态字符串映射至目标标准状态。 */
  it.each([
    ['run', 'running'],
    ['on', 'running'],
    ['ok', 'running'],
    ['normal', 'running'],
    ['good', 'running'],
    ['1', 'running'],
    ['true', 'running'],
    ['idle', 'standby'],
    ['warning', 'standby'],
    ['warn', 'standby'],
    ['uncertain', 'standby'],
    ['degraded', 'standby'],
    ['2', 'standby'],
    ['alert', 'alarm'],
    ['fault', 'alarm'],
    ['error', 'alarm'],
    ['bad', 'alarm'],
    ['critical', 'alarm'],
    ['3', 'alarm'],
    ['off', 'offline'],
    ['down', 'offline'],
    ['disconnected', 'offline'],
    ['0', 'offline'],
    ['false', 'offline'],
  ] as const)('%s 归 %s', (word, expected) => {
    expect(toDeviceStatus(word)).toBe(expected)
  })

  /** 验证词表匹配忽略大小写与首尾空白。 */
  it('大小写与前后空白都吃得下', () => {
    expect(toDeviceStatus('  RUNNING ')).toBe('running')
    expect(toDeviceStatus('Fault')).toBe('alarm')
  })

  /** 验证 warning 语义词与数值 2 同归 standby。 */
  it('告警级的那一组归 standby，与数值 2 同档', () => {
    expect(toDeviceStatus('warning')).toBe(toDeviceStatus(2))
  })

  /** 验证布尔值不参与状态词表映射而直接走回落。 */
  it('布尔不走词表', () => {
    expect(toDeviceStatus(true)).toBe('unknown')
    expect(toDeviceStatus(false)).toBe('unknown')
    expect(toDeviceStatus(true, 'offline')).toBe('offline')
  })

  /** 验证显式传入 unknown 时保留自身而非回落。 */
  it('unknown 不在词表里，但显式传它仍取回自己', () => {
    expect(toDeviceStatus('unknown', 'running')).toBe('unknown')
  })

  /** 验证未收录字符串返回指定的回落状态。 */
  it('词表外的字符串照旧走回落', () => {
    expect(toDeviceStatus('bogus', 'offline')).toBe('offline')
  })
})

/** 校验标准设备状态的中文显示标签。 */
describe('STATUS_LABEL', () => {
  /** 验证全部标准状态均有非空中文标签。 */
  it('每一档都有中文标签', () => {
    for (const status of DEVICE_STATUSES) {
      expect(STATUS_LABEL[status]).not.toBe('')
    }
  })

  /** 验证 unknown 与 offline 对应正确的中文文案。 */
  it('unknown 说的是「无数据」而不是某种运行态', () => {
    expect(STATUS_LABEL.unknown).toBe('无数据')
    expect(STATUS_LABEL.offline).toBe('离线')
  })
})
