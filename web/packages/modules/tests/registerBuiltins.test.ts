/** @fileoverview 验证内置模块的自动发现、幂等注册、确定性排序与缺失默认导出报错。 */
import type { ModuleManifest } from '@dt/contracts'
import { afterEach, describe, expect, it } from 'vitest'

import { registerBuiltinModules } from '../src/registerBuiltins'
import { __resetModules, listModules } from '../src/registry'

/**
 * 构造测试用模块清单。
 * @param type 模块类型标识
 */
function stubManifest(type: string): ModuleManifest {
  return {
    type,
    displayName: type,
    category: '测试',
    defaultSize: { width: 100, height: 100 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: { template: '<i />' } }),
  }
}

afterEach(() => {
  __resetModules()
})

// 内置模块类型清单
const BUILTIN_TYPES = [
  'action-button',
  'bar-chart',
  'calendar-heat',
  'category-combo-chart',
  'clock',
  'container',
  'data-card',
  'data-table',
  'footer',
  'gauge-card',
  'geo-map',
  'header',
  'image-block',
  'info-card',
  'info-feed',
  'info-list',
  'nav-tabs',
  'pie-chart',
  'radar-chart',
  'report-view',
  'text-block',
  'trend-chart',
  'twin-2d-view',
  'twin-view',
  'wind-compass',
]

/** 验证内置模块的自动发现与注册行为。 */
describe('内置模块的自动发现', () => {
  /** 验证全部内置模块目录都会被注册。 */
  it('每个内置模块目录都被注册', () => {
    registerBuiltinModules()

    expect(
      listModules()
        .map((item) => item.type)
        .sort(),
    ).toEqual(BUILTIN_TYPES)
  })

  /** 验证重复调用注册函数不会产生重复项。 */
  it('重复调用不会把模块注册成两份', () => {
    registerBuiltinModules()
    registerBuiltinModules()

    expect(listModules()).toHaveLength(BUILTIN_TYPES.length)
  })

  /** 验证模块注册顺序按文件路径稳定排序。 */
  it('注册顺序按文件路径排序，两次运行一致', () => {
    registerBuiltinModules({
      './modules/zeta/manifest.ts': { default: stubManifest('zeta') },
      './modules/alpha/manifest.ts': { default: stubManifest('alpha') },
    })

    expect(listModules().map((item) => item.type)).toEqual(['alpha', 'zeta'])
  })

  /** 验证清单缺少默认导出时抛出带路径的错误。 */
  it('目录在而默认导出不在时抛出，指名是哪一个目录', () => {
    expect(() => {
      registerBuiltinModules({ './modules/ghost/manifest.ts': {} })
    }).toThrow('./modules/ghost/manifest.ts')
  })
})
