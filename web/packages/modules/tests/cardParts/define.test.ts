/**
 * @fileoverview 验证卡片部件定义的字段键前缀化、类型条件补全以及配置去前缀读取契约。
 */
import { describe, expect, it } from 'vitest'

import {
  CARD_PART_KIND_KEY,
  defineCardPart,
  partConfigOf,
  partFieldKey,
} from '../../src/cardParts/define'

/** 空的异步占位部件加载器。 */
const NOOP = () => Promise.resolve({ default: {} })

/** 构造带嵌套条件字段的示例进度条部件定义。 */
function meter() {
  return defineCardPart({
    kind: 'meter',
    label: '进度条',
    icon: 'gauge',
    hint: '把读数画成一条占比。',
    slots: ['value', 'ratio'],
    fields: [
      { key: 'color', label: '颜色', type: 'color', default: '' },
      {
        key: 'showTarget',
        label: '显示目标线',
        type: 'boolean',
        default: false,
      },
      {
        key: 'target',
        label: '目标值',
        type: 'number',
        default: 0,
        when: { key: 'showTarget', in: [true] },
      },
    ],
    component: NOOP,
  })
}

/** 部件字段键前缀化规则。 */
describe('键前缀化', () => {
  /** 验证顶层配置字段键均添加部件类型前缀。 */
  it('顶层键都加上了档名前缀', () => {
    expect(meter().fields.map((one) => one.key)).toEqual([
      'meter-color',
      'meter-showTarget',
      'meter-target',
    ])
  })

  /** 验证字段前缀使用连字符拼接。 */
  it('前缀用 `-` 不用 `.`——仓里有按点号切配置路径的地方', () => {
    expect(partFieldKey('meter', 'color')).toBe('meter-color')
  })

  /** 验证嵌套对象与数组子字段键及其内部条件保持原样。 */
  it('object 的子字段与 array 的行字段一律不动', () => {
    const part = defineCardPart({
      kind: 'demo',
      label: '演示',
      icon: 'gauge',
      hint: '演示。',
      slots: [],
      fields: [
        {
          key: 'box',
          label: '盒',
          type: 'object',
          fields: [
            { key: 'size', label: '大小', type: 'number', default: 1 },
            {
              key: 'gap',
              label: '间距',
              type: 'number',
              default: 1,
              when: { key: 'size', in: [2] },
            },
          ],
        },
      ],
      component: NOOP,
    })
    const [box] = part.fields

    expect(box?.key).toBe('demo-box')
    expect(box?.fields?.map((one) => one.key)).toEqual(['size', 'gap'])
    expect(box?.fields?.[1]?.when).toEqual({ key: 'size', in: [2] })
  })
})

/** 部件类型条件补全与链式引用规则。 */
describe('kind 条件', () => {
  /** 验证无显式条件的顶层字段自动补上类型匹配条件。 */
  it('没有自己 when 的字段补上 kind 条件', () => {
    const [color] = meter().fields

    expect(color?.when).toEqual({ key: CARD_PART_KIND_KEY, in: ['meter'] })
  })

  /** 验证已有条件引用的目标键同步添加类型前缀。 */
  it('作者自己写的 when 里那个键也前缀化，链式上溯才接得上', () => {
    const target = meter().fields.find((one) => one.key === 'meter-target')

    expect(target?.when).toEqual({ key: 'meter-showTarget', in: [true] })
  })

  /** 验证条件链上的父级字段已携带类型匹配条件。 */
  it('链条真的接得上：那一环自己带着 kind 条件', () => {
    const fields = meter().fields
    const target = fields.find((one) => one.key === 'meter-target')
    const parent = fields.find((one) => one.key === target?.when?.key)

    expect(parent?.when).toEqual({ key: CARD_PART_KIND_KEY, in: ['meter'] })
  })
})

/** 按部件类型提取并去除键前缀的配置读取规则。 */
describe('去前缀', () => {
  /** 验证仅提取当前类型字段并去除类型前缀。 */
  it('只留这一档自己的键，且键名去掉前缀', () => {
    const row = {
      kind: 'meter',
      'meter-color': '#f00',
      'value-size': 24,
      label: '甲',
    }

    expect(partConfigOf('meter', row)).toEqual({ color: '#f00' })
  })

  /** 验证缺少该类型配置键时返回空对象。 */
  it('这一档一个键都没配时给空对象，不给 undefined', () => {
    expect(partConfigOf('meter', { kind: 'meter' })).toEqual({})
  })

  /** 验证提取结果不包含其他部件类型的字段键。 */
  it('别档的键一个都不漏进来', () => {
    const row = { 'badge-color': '#0f0', 'meter-color': '#f00' }

    expect(partConfigOf('badge', row)).toEqual({ color: '#0f0' })
  })
})
