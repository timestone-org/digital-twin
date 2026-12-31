/**
 * @fileoverview 验证卡片部件注册表的登记、查询、重复登记告警、顺序保持与缺失项检测契约。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { defineCardPart } from '../../src/cardParts/define'
import {
  __resetCardParts,
  getCardPart,
  listCardParts,
  missingCardParts,
  registerCardPart,
  setCardPartWarn,
} from '../../src/cardParts/registry'
import type { CardPartInput } from '../../src/cardParts/types'

/**
 * 构造用于注册表测试的卡片部件定义。
 * @param kind 部件类型标识
 * @param over 需要覆盖的部件定义字段
 */
function part(kind: string, over: Partial<CardPartInput> = {}) {
  return defineCardPart({
    kind,
    label: kind,
    icon: 'gauge',
    hint: '演示。',
    slots: [],
    fields: [],
    component: () => Promise.resolve({ default: {} }),
    ...over,
  })
}

afterEach(__resetCardParts)

/** 部件登记、查询与排序契约。 */
describe('登记', () => {
  /** 验证登记后的部件可按类型标识查回同一实例。 */
  it('登记后按档查得到', () => {
    const meter = part('meter')
    registerCardPart(meter)

    expect(getCardPart('meter')).toBe(meter)
  })

  /** 验证查询未登记类型时返回 undefined 且不抛错。 */
  it('没登记过的档查出来是 undefined，不抛', () => {
    expect(getCardPart('meter')).toBeUndefined()
  })

  /** 验证空白类型标识在登记时抛出错误。 */
  it('没有 kind 的定义当场抛，不静默塞进表里', () => {
    expect(() => registerCardPart(part(' '))).toThrow(/kind/)
  })

  /** 验证同类型登记新定义时覆盖旧项并触发一次告警。 */
  it('同档后登记者生效，并经告警槽提一句', () => {
    const sink = vi.fn()
    setCardPartWarn(sink)
    registerCardPart(part('meter'))
    const second = part('meter')
    registerCardPart(second)

    expect(getCardPart('meter')).toBe(second)
    expect(sink).toHaveBeenCalledTimes(1)
  })

  /** 验证重复登记同一定义实例时不触发告警。 */
  it('同一个定义重复登记不告警——热替换会这么干', () => {
    const sink = vi.fn()
    setCardPartWarn(sink)
    const meter = part('meter')
    registerCardPart(meter)
    registerCardPart(meter)

    expect(sink).not.toHaveBeenCalled()
  })

  /** 验证部件列表顺序与登记先后顺序一致。 */
  it('顺序即登记先后——「加部件」菜单按它摆', () => {
    registerCardPart(part('value'))
    registerCardPart(part('meter'))

    expect(listCardParts().map((one) => one.kind)).toEqual(['value', 'meter'])
  })
})

/** 缺失部件检测契约。 */
describe('自检', () => {
  /** 验证正确列出目标列表中尚未登记的部件类型。 */
  it('列出还没登记的那些档', () => {
    registerCardPart(part('value'))

    expect(missingCardParts(['value', 'meter'])).toEqual(['meter'])
  })

  /** 验证所有目标类型均已登记时返回空列表。 */
  it('全都登记过时是空表', () => {
    registerCardPart(part('value'))

    expect(missingCardParts(['value'])).toEqual([])
  })
})
