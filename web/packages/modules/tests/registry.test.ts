/** @fileoverview 验证模块注册中心的运行期注册、覆盖告警、类型校验与定义辅助契约。 */
import type { ModuleManifest } from '@dt/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  __resetModules,
  defineModule,
  getModule,
  listModules,
  registerModule,
  setModuleWarn,
} from '../src/registry'

/**
 * 构造外部来源的测试模块清单。
 * @param type 模块类型标识
 * @param displayName 模块显示名称
 */
function foreignManifest(type: string, displayName: string): ModuleManifest {
  return {
    type,
    displayName,
    category: '第三方',
    defaultSize: { width: 240, height: 120 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: { template: '<i />' } }),
  }
}

afterEach(() => {
  __resetModules()
})

/** 验证运行期注册与查询行为。 */
describe('运行期注册', () => {
  /** 验证外部清单注册后可按类型查到并出现在列表中。 */
  it('仓外来源的清单注册后能按类型取回，也出现在清单列表里', () => {
    const manifest = foreignManifest('vendor-gauge', '第三方仪表')

    registerModule(manifest)

    expect(getModule('vendor-gauge')).toBe(manifest)
    expect(listModules()).toEqual([manifest])
  })

  /** 验证未注册类型查询返回 undefined。 */
  it('没注册过的类型取回 undefined', () => {
    expect(getModule('vendor-gauge')).toBeUndefined()
  })

  /** 验证清单列表保持注册先后顺序。 */
  it('清单列表的顺序就是注册先后', () => {
    const first = foreignManifest('vendor-a', '甲')
    const second = foreignManifest('vendor-b', '乙')

    registerModule(first)
    registerModule(second)

    expect(listModules().map((item) => item.type)).toEqual([
      'vendor-a',
      'vendor-b',
    ])
  })

  /** 验证重置后注册表为空。 */
  it('复位后注册表是空的', () => {
    registerModule(foreignManifest('vendor-a', '甲'))

    __resetModules()

    expect(listModules()).toEqual([])
  })
})

/** 验证同类型重复注册的覆盖与告警行为。 */
describe('同类型重复注册', () => {
  /** 验证后注册的同类型清单覆盖先前清单。 */
  it('后注册的清单生效', () => {
    const older = foreignManifest('vendor-a', '旧名')
    const newer = foreignManifest('vendor-a', '新名')

    registerModule(older)
    registerModule(newer)

    expect(getModule('vendor-a')).toBe(newer)
    expect(listModules()).toHaveLength(1)
  })

  /** 验证同类型不同清单覆盖时触发告警回调。 */
  it('撞了类型要经告警槽说一句', () => {
    const warn = vi.fn()
    setModuleWarn(warn)

    registerModule(foreignManifest('vendor-a', '甲'))
    registerModule(foreignManifest('vendor-a', '乙'))

    expect(warn).toHaveBeenCalledTimes(1)
    expect(warn.mock.calls[0]?.[0]).toContain('vendor-a')
  })

  /** 验证重复注册同一清单实例时不触发告警。 */
  it('同一份清单再注册一次不告警', () => {
    const warn = vi.fn()
    setModuleWarn(warn)
    const manifest = foreignManifest('vendor-a', '甲')

    registerModule(manifest)
    registerModule(manifest)

    expect(warn).not.toHaveBeenCalled()
  })

  /** 验证未设置告警回调时重复注册仍可正常覆盖。 */
  it('没装告警槽时重复注册照样成功', () => {
    registerModule(foreignManifest('vendor-a', '甲'))
    registerModule(foreignManifest('vendor-a', '乙'))

    expect(getModule('vendor-a')?.displayName).toBe('乙')
  })
})

/** 验证缺失或无效模块类型时的错误处理。 */
describe('缺 type 直接抛', () => {
  /** 验证空字符串类型会抛出错误。 */
  it('空串不算类型', () => {
    expect(() => {
      registerModule({ ...foreignManifest('x', '甲'), type: '' })
    }).toThrow('模块清单必须有 type')
  })

  /** 验证纯空白类型会抛出错误。 */
  it('全是空白也不算类型', () => {
    expect(() => {
      registerModule({ ...foreignManifest('x', '甲'), type: '   ' })
    }).toThrow('模块清单必须有 type')
  })

  /** 验证缺少 type 字段时会抛出错误。 */
  it('压根没有这个字段也抛', () => {
    const broken = foreignManifest('x', '甲')
    Reflect.deleteProperty(broken, 'type')

    expect(() => {
      registerModule(broken)
    }).toThrow('模块清单必须有 type')
  })
})

/** 验证 defineModule 的无副作用契约。 */
describe('defineModule', () => {
  /** 验证 defineModule 原样返回传入的清单对象。 */
  it('原样返回同一个对象', () => {
    const manifest = foreignManifest('vendor-a', '甲')

    expect(defineModule(manifest)).toBe(manifest)
  })

  /** 验证 defineModule 不会将清单写入注册表。 */
  it('只收窄类型，自己不注册', () => {
    defineModule(foreignManifest('vendor-a', '甲'))

    expect(listModules()).toEqual([])
  })
})
