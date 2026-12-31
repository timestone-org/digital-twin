/**
 * @fileoverview 容器内部布局、标题条判定与内容区内缩计算契约测试。
 */
import type { ConfigField, ModuleManifest } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  CONTAINER_CONFIG_KEY,
  CONTAINER_PAD_DEFAULT_PX,
  SHOW_TITLE_CONFIG_KEY,
  TITLE_BAR_HEIGHT_PX,
  hasTitleBar,
  readContainerLayout,
  resolveContentInset,
} from '../../src/shared/container'

// 标题条开关配置字段定义
const TITLE_FIELD: ConfigField = {
  key: SHOW_TITLE_CONFIG_KEY,
  label: '显示标题条',
  type: 'boolean',
  default: false,
}

/**
 * 构造包含指定配置项列表的最小模块清单。
 * @param configSchema 模块配置字段定义列表
 */
function manifest(configSchema: ConfigField[]): ModuleManifest {
  return {
    type: 'demo',
    displayName: '演示',
    category: '演示',
    defaultSize: { width: 100, height: 100 },
    configSchema,
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
  }
}

const BARRED = manifest([TITLE_FIELD]) // 声明了标题条开关的容器清单
const BARLESS = manifest([]) // 未声明标题条开关的模块清单

/** 校验容器内部布局读取规则。 */
describe('容器内部布局', () => {
  /** 验证合法内边距值原样返回。 */
  it('内边距原样取回', () => {
    expect(readContainerLayout({ pad: 16 })).toEqual({ pad: 16 })
  })

  /** 验证缺失与非法内边距值回落到默认内边距。 */
  it('缺键与脏值都回落到缺省内边距', () => {
    expect(readContainerLayout(undefined)).toEqual({ pad: 8 })
    expect(readContainerLayout({ pad: '16' })).toEqual({ pad: 8 })
    expect(CONTAINER_PAD_DEFAULT_PX).toBe(8)
  })

  /** 验证显式配置的 0 内边距被保留。 */
  it('内边距为 0 时不被当成缺省顶掉', () => {
    expect(readContainerLayout({ pad: 0 })).toEqual({ pad: 0 })
  })
})

/** 校验标题条存在性判定。 */
describe('标题条的有无由清单说了算', () => {
  /** 验证仅在清单声明标题条开关时判定为支持标题条。 */
  it('清单声明了开关才算有条', () => {
    expect(hasTitleBar(BARRED)).toBe(true)
    expect(hasTitleBar(BARLESS)).toBe(false)
    expect(hasTitleBar(undefined)).toBe(false)
  })
})

/** 校验容器内容区四边内缩计算规则。 */
describe('内容区内缩', () => {
  /** 验证空配置默认不预留标题条高度。 */
  it('空配置不留标题条的高度', () => {
    expect(resolveContentInset({}, BARRED)).toEqual({
      top: 8,
      right: 8,
      bottom: 8,
      left: 8,
    })
  })

  /** 验证显式关闭标题条时不预留标题条高度。 */
  it('显式关掉标题条同样不留高度', () => {
    expect(
      resolveContentInset({ [SHOW_TITLE_CONFIG_KEY]: false }, BARRED).top,
    ).toBe(8)
  })

  /** 验证开启标题条时顶部内缩叠加标题条高度。 */
  it('开了标题条才在顶部加出条的高度', () => {
    expect(
      resolveContentInset({ [SHOW_TITLE_CONFIG_KEY]: true }, BARRED),
    ).toEqual({
      top: 8 + TITLE_BAR_HEIGHT_PX,
      right: 8,
      bottom: 8,
      left: 8,
    })
  })

  /** 验证清单未声明标题条开关时忽略配置中的 true。 */
  it('壳里没有标题条的模块，存量配置里遗留的 true 也不占位', () => {
    expect(
      resolveContentInset({ [SHOW_TITLE_CONFIG_KEY]: true }, BARLESS).top,
    ).toBe(8)
  })

  /** 验证四边内缩值随配置内边距同步变化。 */
  it('四边内缩跟着内边距走', () => {
    expect(
      resolveContentInset({ [CONTAINER_CONFIG_KEY]: { pad: 20 } }, BARRED),
    ).toEqual({ top: 20, right: 20, bottom: 20, left: 20 })
  })

  /** 验证字符串类型的标题条开关按关闭处理。 */
  it('标题条开关是字符串时按没开算', () => {
    expect(
      resolveContentInset({ [SHOW_TITLE_CONFIG_KEY]: 'true' }, BARRED).top,
    ).toBe(8)
  })
})
