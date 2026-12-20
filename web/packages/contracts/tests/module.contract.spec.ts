/** @fileoverview 模块系统各闭合枚举集合及其类型成员对齐的契约测试。 */
import { describe, expect, it } from 'vitest'

import {
  BINDING_DATA_TYPES,
  CONFIG_FIELD_SPANS,
  CONFIG_FIELD_TYPES,
  INTERACTION_EVENTS,
  MODULE_CHROMES,
  MODULE_CONNECTION_STATES,
  MODULE_REGIONS,
  MODULE_STATUSES,
} from '../src/index'
import type {
  BindingDataType,
  ConfigFieldSpan,
  ConfigFieldType,
  InteractionEventName,
  ModuleChrome,
  ModuleConnectionState,
  ModuleRegion,
  ModuleStatus,
} from '../src/index'

// 配置字段控件类型成员全集
const CONFIG_FIELD_TYPE_MEMBERS: Record<ConfigFieldType, true> = {
  string: true,
  textarea: true,
  number: true,
  boolean: true,
  enum: true,
  color: true,
  range: true,
  array: true,
  object: true,
  font: true,
  style: true,
  image: true,
  json: true,
  'dashboard-ref': true,
  'report-template': true,
}
// 配置字段栅格占位类型成员全集
const CONFIG_FIELD_SPAN_MEMBERS: Record<ConfigFieldSpan, true> = {
  half: true,
  full: true,
}
// 绑定槽数据类型成员全集
const BINDING_DATA_TYPE_MEMBERS: Record<BindingDataType, true> = {
  number: true,
  boolean: true,
  string: true,
  enum: true,
}
// 模块卡片框类型成员全集
const MODULE_CHROME_MEMBERS: Record<ModuleChrome, true> = {
  card: true,
  bare: true,
}
// 模块钉位区域类型成员全集
const MODULE_REGION_MEMBERS: Record<ModuleRegion, true> = {
  header: true,
  footer: true,
}
// 模块状态类型成员全集
const MODULE_STATUS_MEMBERS: Record<ModuleStatus, true> = {
  loading: true,
  connected: true,
  stale: true,
  empty: true,
  unbound: true,
  error: true,
}
// 模块连接态类型成员全集
const MODULE_CONNECTION_STATE_MEMBERS: Record<ModuleConnectionState, true> = {
  connecting: true,
  open: true,
  reconnecting: true,
  closed: true,
  error: true,
}
// 节点联动事件类型成员全集
const INTERACTION_EVENT_MEMBERS: Record<InteractionEventName, true> = {
  click: true,
  change: true,
  select: true,
  roamComplete: true,
}

/** 校验配置字段控件类型与占位集合。 */
describe('配置字段', () => {
  /** 校验控件类型常量包含完整十五档。 */
  it('控件类型是这十五档', () => {
    expect([...CONFIG_FIELD_TYPES]).toEqual([
      'string',
      'textarea',
      'number',
      'boolean',
      'enum',
      'color',
      'range',
      'array',
      'object',
      'font',
      'style',
      'image',
      'json',
      'dashboard-ref',
      'report-template',
    ])
  })

  /** 校验控件类型成员与运行时常量一致。 */
  it('控件类型的类型成员与运行时常量对齐', () => {
    expect(Object.keys(CONFIG_FIELD_TYPE_MEMBERS).sort()).toEqual(
      [...CONFIG_FIELD_TYPES].sort(),
    )
  })

  /** 校验栅格占位常量及类型成员对齐。 */
  it('栅格占位只有半行与整行两档', () => {
    expect([...CONFIG_FIELD_SPANS]).toEqual(['half', 'full'])
    expect(Object.keys(CONFIG_FIELD_SPAN_MEMBERS).sort()).toEqual(
      [...CONFIG_FIELD_SPANS].sort(),
    )
  })
})

/** 校验绑定槽数据类型集合。 */
describe('绑定槽', () => {
  /** 校验槽数据类型常量包含完整四档。 */
  it('槽的数据类型是这四档', () => {
    expect([...BINDING_DATA_TYPES]).toEqual([
      'number',
      'boolean',
      'string',
      'enum',
    ])
  })

  /** 校验槽数据类型成员与运行时常量一致。 */
  it('槽数据类型的类型成员与运行时常量对齐', () => {
    expect(Object.keys(BINDING_DATA_TYPE_MEMBERS).sort()).toEqual(
      [...BINDING_DATA_TYPES].sort(),
    )
  })
})

/** 校验模块清单中的卡片框与区域枚举。 */
describe('模块清单', () => {
  /** 校验卡片框常量及类型成员对齐。 */
  it('卡片框只有套框与裸渲染两档', () => {
    expect([...MODULE_CHROMES]).toEqual(['card', 'bare'])
    expect(Object.keys(MODULE_CHROME_MEMBERS).sort()).toEqual(
      [...MODULE_CHROMES].sort(),
    )
  })

  /** 校验钉位区域常量及类型成员对齐。 */
  it('钉位区域只有页头与页脚两档', () => {
    expect([...MODULE_REGIONS]).toEqual(['header', 'footer'])
    expect(Object.keys(MODULE_REGION_MEMBERS).sort()).toEqual(
      [...MODULE_REGIONS].sort(),
    )
  })
})

/** 校验模块状态与连接态集合。 */
describe('模块状态', () => {
  /** 校验模块状态常量包含完整六档。 */
  it('六档各自对应一种「现在为什么长这样」', () => {
    expect([...MODULE_STATUSES]).toEqual([
      'loading',
      'connected',
      'stale',
      'empty',
      'unbound',
      'error',
    ])
  })

  /** 校验模块状态包含陈旧档位。 */
  it('⚠ 陈旧是一档状态：通道断了、屏上挂着最后已知值时必须标出来', () => {
    expect(MODULE_STATUSES).toContain('stale')
  })

  /** 校验模块状态类型成员与运行时常量一致。 */
  it('状态的类型成员与运行时常量对齐', () => {
    expect(Object.keys(MODULE_STATUS_MEMBERS).sort()).toEqual(
      [...MODULE_STATUSES].sort(),
    )
  })

  /** 校验空值与错误状态作为独立档位存在。 */
  it('「还没收到值」与「取不到」是两档，不许合并', () => {
    expect(MODULE_STATUSES).toContain('empty')
    expect(MODULE_STATUSES).toContain('error')
  })

  /** 校验连接态类型成员与运行时常量一致。 */
  it('连接态的类型成员与运行时常量对齐', () => {
    expect(Object.keys(MODULE_CONNECTION_STATE_MEMBERS).sort()).toEqual(
      [...MODULE_CONNECTION_STATES].sort(),
    )
  })
})

/** 校验节点联动事件集合。 */
describe('节点联动', () => {
  /** 校验联动事件类型成员与运行时常量一致。 */
  it('联动事件的类型成员与运行时常量对齐', () => {
    expect(Object.keys(INTERACTION_EVENT_MEMBERS).sort()).toEqual(
      [...INTERACTION_EVENTS].sort(),
    )
  })
})
