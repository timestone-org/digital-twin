/**
 * @fileoverview 验证 2D 孪生模块清单的身份声明、状态与联动配置、绑定槽、
 * 绑定行信息回调、配置字段约束与演示场景配置。
 */
import type { BindingSpec } from '@dt/contracts'
import {
  TWIN_2D_CONFIG_KEY,
  TWIN_2D_EDGE_BINDING_KEY,
  TWIN_2D_NODE_BINDING_KEY,
  TWIN_2D_STATUS_BINDING_KEY,
  TWIN_2D_VIEW_BINDINGS,
} from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/twin-2d-view/manifest'

// 双节点单连线测试场景
const SCENE = {
  version: 1,
  nodes: [
    { id: 'hx', styleId: 'heat-exchanger', label: '换热站' },
    { id: 'term', styleId: 'bath-terminal', label: '洗浴终端' },
  ],
  edges: [{ id: 'e1', from: { nodeId: 'hx' }, to: { nodeId: 'term' } }],
}

/**
 * 按键名查找清单配置字段。
 * @param key 配置字段键名
 */
function field(key: string) {
  return manifest.configSchema.find((item) => item.key === key)
}

/**
 * 按键名查找清单绑定槽声明。
 * @param key 绑定槽键名
 */
function binding(key: string): BindingSpec | undefined {
  return manifest.bindings.find((item) => item.key === key)
}

/** 验证 2D 孪生清单的基础身份与外观支持声明。 */
describe('2D 孪生清单的身份', () => {
  /** 验证模块类型、分类、图标与默认卡片边框模式。 */
  it('是孪生分类下的一块套框模块，图标取网络拓扑那一枚', () => {
    expect(manifest.type).toBe('twin-2d-view')
    expect(manifest.category).toBe('孪生')
    expect(manifest.icon).toBe('network')
    expect(manifest.chrome).toBeUndefined()
  })

  /** 验证未屏蔽任何外观配置键。 */
  it('一个 chrome 键都不声明为不支持', () => {
    expect(manifest.unsupportedChromeKeys).toBeUndefined()
  })

  /** 验证配置分组顺序及不包含模块名分组。 */
  it('配置面按标题、画面、运行态三组分开，没有一组叫模块名', () => {
    const groups = [...new Set(manifest.configSchema.map((item) => item.group))]

    expect(groups).toEqual(['画面', '标题', '运行态'])
    expect(groups).not.toContain(manifest.displayName)
  })

  /** 验证内容键包含标题、场景文档与内置图标开关。 */
  it('套用外观不会覆盖图文档、标题或内置图标能力', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      TWIN_2D_CONFIG_KEY,
      'showSprite',
    ])
  })
})

/** 验证 2D 孪生清单的状态接管、联动事件与子编辑器声明。 */
describe('2D 孪生清单的状态与联动声明', () => {
  /** 验证模块自行展示逐格取数状态。 */
  it('逐格自报取数状态，坏一个读数不盖住整块', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
  })

  /** 验证联动事件显式声明为 select。 */
  it('上抛的事件名显式声明成 select，不吃缺省的 click', () => {
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.interactionEvents).toEqual(['select'])
  })

  /** 验证模块不开启宿主整块点击。 */
  it('整块可点刻意不开', () => {
    expect(manifest.hostClickable).toBeUndefined()
  })

  /** 验证场景文档交由 2D 孪生子编辑器维护。 */
  it('图文档那一段交给 2D 孪生编辑器接管', () => {
    expect(manifest.subEditor).toEqual({
      configKey: TWIN_2D_CONFIG_KEY,
      routeName: 'twin-2d-editor',
      label: '打开 2D 孪生编辑器',
      hint: expect.stringContaining('保存'),
    })
  })

  /** 验证子编辑器接管的字段为无子表单的对象类型。 */
  it('被接管的键就是 schema 里那个没有 fields 的 object 字段', () => {
    const taken = field(manifest.subEditor?.configKey ?? '')
    expect(taken?.type).toBe('object')
    expect(taken?.fields).toBeUndefined()
  })
})

/** 验证 2D 孪生清单的绑定槽结构。 */
describe('2D 孪生清单的绑定槽', () => {
  /** 验证绑定槽列表与公共常量完全一致。 */
  it('绑定槽直接摊开公共常量，不在清单里抄一份键名', () => {
    expect(manifest.bindings).toEqual([...TWIN_2D_VIEW_BINDINGS])
  })

  /** 验证三个绑定槽均为绑定实体的数组槽。 */
  it('三个槽都是钉在实体上的数组槽，索引可以留空', () => {
    const keys = [
      TWIN_2D_NODE_BINDING_KEY,
      TWIN_2D_STATUS_BINDING_KEY,
      TWIN_2D_EDGE_BINDING_KEY,
    ]

    expect(keys.map((key) => binding(key)?.isArray)).toEqual([true, true, true])
    expect(keys.map((key) => binding(key)?.isEntityPinned)).toEqual([
      true,
      true,
      true,
    ])
  })

  /** 验证每个数组绑定槽的子槽键集合。 */
  it('每个数组槽都声明了自己的行内子槽', () => {
    expect(
      binding(TWIN_2D_NODE_BINDING_KEY)?.arrayFields?.map((sub) => sub.key),
    ).toEqual(['value'])
    expect(
      binding(TWIN_2D_STATUS_BINDING_KEY)?.arrayFields?.map((sub) => sub.key),
    ).toEqual(['status'])
    expect(
      binding(TWIN_2D_EDGE_BINDING_KEY)?.arrayFields?.map((sub) => sub.key),
    ).toEqual(['active', 'direction', 'value'])
  })

  /** 验证状态子槽不声明枚举映射。 */
  it('状态子槽刻意不给 enumMap', () => {
    expect(
      binding(TWIN_2D_STATUS_BINDING_KEY)?.arrayFields?.[0]?.enumMap,
    ).toBeUndefined()
  })
})

/** 验证清单提供的绑定行数与行标题回调。 */
describe('2D 孪生清单自述的绑定行', () => {
  /** 验证空配置下三个绑定槽的行数均为零。 */
  it('三个槽的行数都给了，一个实体都没有时给零', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({
      [TWIN_2D_NODE_BINDING_KEY]: 0,
      [TWIN_2D_STATUS_BINDING_KEY]: 0,
      [TWIN_2D_EDGE_BINDING_KEY]: 0,
    })
  })

  /** 验证绑定行数随场景节点与连线数量变化。 */
  it('行数跟着图上的实体走：两个节点一条连线', () => {
    const counts = manifest.bindingRowCounts?.({ [TWIN_2D_CONFIG_KEY]: SCENE })

    expect(counts?.[TWIN_2D_STATUS_BINDING_KEY]).toBe(2)
    expect(counts?.[TWIN_2D_EDGE_BINDING_KEY]).toBe(1)
  })

  /** 验证行标题同时包含显示名称与实体标识。 */
  it('行标题给的是名字加实体 id 两样', () => {
    const labels = manifest.bindingRowLabels?.({ [TWIN_2D_CONFIG_KEY]: SCENE })

    expect(labels?.['nodeStatus[0].status']).toEqual({
      title: '换热站',
      id: 'hx',
    })
    expect(labels?.['edgeValues[0].active']).toEqual({
      title: '换热站 → 洗浴终端',
      id: 'e1',
    })
  })
})

/** 验证 2D 孪生清单的配置字段默认值、选项与显示条件。 */
describe('2D 孪生清单的配置字段', () => {
  /** 验证标题与流动动画开关未设置默认值。 */
  it('标题与流动动画开关刻意不给缺省', () => {
    expect(field('title')?.default).toBeUndefined()
    expect(field('animateFlow')?.default).toBeUndefined()
  })

  /** 验证画面相关字段的默认值与数值范围。 */
  it('画面那一段的缺省与舞台里写死那版逐值相同', () => {
    expect(field('fitMode')?.default).toBe('contain')
    expect(field('fitPadding')).toMatchObject({ default: 4, min: 0, max: 20 })
    expect(field('showSprite')?.default).toBe(true)
    expect(field('flowSpeed')).toMatchObject({ default: 1, min: 0.5, max: 5 })
  })

  /** 验证场景文档字段为无子表单的对象类型。 */
  it('图那一段是不给子表单的 object', () => {
    expect(field(TWIN_2D_CONFIG_KEY)?.type).toBe('object')
    expect(field(TWIN_2D_CONFIG_KEY)?.fields).toBeUndefined()
  })

  /** 验证显示条件引用的键均已声明。 */
  it('两条显示条件都指着清单里真有的字段', () => {
    const declared = new Set(manifest.configSchema.map((item) => item.key))
    const pointed = ['fitPadding', 'flowSpeed'].map(
      (key) => field(key)?.when?.key ?? '',
    )

    expect(pointed.map((key) => declared.has(key))).toEqual([true, true])
  })

  /** 验证显示条件各自只在目标取值下触发。 */
  it('两条显示条件各自只在那一档取值下成立', () => {
    expect(field('fitPadding')?.when?.in).toEqual(['contain'])
    expect(field('flowSpeed')?.when?.in).toEqual([true])
  })

  /** 验证缩放模式选项集合与舞台支持范围一致。 */
  it('缩放档的下拉项就是舞台认得的那五档', () => {
    expect((field('fitMode')?.options ?? []).map((item) => item.value)).toEqual(
      ['contain', 'width', 'height', 'stretch', 'none'],
    )
  })
})

/** 验证 2D 孪生清单的预览演示配置。 */
describe('2D 孪生清单的演示配置', () => {
  /** 验证预览配置仅包含场景文档键。 */
  it('演示只给图这一个键，不碰别的配置', () => {
    expect(Object.keys(manifest.preview?.config ?? {})).toEqual([
      TWIN_2D_CONFIG_KEY,
    ])
  })

  /** 验证预览场景包含三节点与两连线。 */
  it('演示图是一条三节点两连线的链路', () => {
    const scene = manifest.preview?.config?.[TWIN_2D_CONFIG_KEY]

    expect(scene).toMatchObject({
      nodes: [{ id: 'src' }, { id: 'hx' }, { id: 'term' }],
      edges: [{ id: 'e1' }, { id: 'e2' }],
    })
  })
})
