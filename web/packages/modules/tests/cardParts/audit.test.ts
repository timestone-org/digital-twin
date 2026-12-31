/**
 * @fileoverview 验证卡片部件审计函数的必填项、重名、悬空条件、无效子槽与类型条件检查。
 */
import { describe, expect, it } from 'vitest'

import {
  danglingPartConditions,
  duplicateFieldKeys,
  fieldsWithoutKindCondition,
  incompleteParts,
  strayPartSlots,
} from '../../src/testing/cardPartsAudit'
import { CARD_PART_KIND_KEY, defineCardPart } from '../../src/cardParts/define'
import type {
  CardPartDefinition,
  CardPartInput,
} from '../../src/cardParts/types'

/** 空的异步占位部件加载器。 */
const NOOP = () => Promise.resolve({ default: {} })

/**
 * 构造用于审计测试的卡片部件定义。
 * @param over 需要覆盖的部件定义字段
 */
function part(over: Partial<CardPartInput> = {}): CardPartDefinition {
  return defineCardPart({
    kind: 'meter',
    label: '进度条',
    icon: 'gauge',
    hint: '把读数画成一条占比。',
    slots: ['value'],
    fields: [{ key: 'color', label: '颜色', type: 'color', default: '' }],
    component: NOOP,
    ...over,
  })
}

/** 必填元信息与加载器完整性检查。 */
describe('必填项', () => {
  /** 验证必填项完整的部件通过检查。 */
  it('齐了就放行', () => {
    expect(incompleteParts([part()])).toEqual([])
  })

  /** 验证缺少图标的部件被检出。 */
  it('缺 icon 逮得住——菜单里没图标且不报错', () => {
    expect(incompleteParts([part({ icon: '' })])).toEqual(['meter.icon'])
  })

  /** 验证缺少或仅为空白的说明文案被检出。 */
  it('缺 hint 逮得住——用户与模型都猜不出什么时候用它', () => {
    expect(incompleteParts([part({ hint: '  ' })])).toEqual(['meter.hint'])
  })

  /** 验证加载器非函数的部件被检出。 */
  it('加载器不是函数逮得住', () => {
    const broken = {
      ...part(),
      component: null,
    } as unknown as CardPartDefinition

    expect(incompleteParts([broken])).toEqual(['meter.component'])
  })
})

/** 部件字段键唯一性检查。 */
describe('字段键重名', () => {
  /** 验证不同类型部件各自拥有独立前缀且不冲突。 */
  it('两个部件各有自己的前缀，不重名', () => {
    expect(duplicateFieldKeys([part(), part({ kind: 'badge' })])).toEqual([])
  })

  /** 验证同类型部件重复登记导致的字段键重名被检出。 */
  it('同档登记两次导致的重名逮得住', () => {
    expect(duplicateFieldKeys([part(), part()])).toEqual(['meter-color'])
  })
})

/** 条件显示目标键存在性检查。 */
describe('指空的条件', () => {
  /** 验证条件引用有效键的部件通过检查。 */
  it('正常的链条放行', () => {
    expect(danglingPartConditions([part()], [CARD_PART_KIND_KEY])).toEqual([])
  })

  /** 验证条件引用不存在键的情况被检出。 */
  it('when 指向一个并不存在的键时逮得住', () => {
    const typo = part({
      fields: [
        { key: 'a', label: 'A', type: 'boolean', default: false },
        {
          key: 'b',
          label: 'B',
          type: 'number',
          default: 0,
          when: { key: 'aa', in: [true] },
        },
      ],
    })

    expect(danglingPartConditions([typo], [CARD_PART_KIND_KEY])).toEqual([
      'meter-b → meter-aa',
    ])
  })

  /** 验证引用外层允许键的条件不被误报为悬空。 */
  it('外层键（kind 与格级那几个）不算指空', () => {
    expect(danglingPartConditions([part()], [CARD_PART_KIND_KEY])).toEqual([])
  })
})

/** 部件声明子槽合法性检查。 */
describe('子槽声明', () => {
  /** 验证声明的子槽均在允许集合内时通过检查。 */
  it('声明的槽都真有时放行', () => {
    expect(strayPartSlots([part()], ['value', 'aux'])).toEqual([])
  })

  /** 验证声明了未知子槽的部件被检出。 */
  it('声明了一个不存在的槽时逮得住', () => {
    const bad = part({ slots: ['level'] as never })

    expect(strayPartSlots([bad], ['value', 'aux'])).toEqual(['meter.level'])
  })
})

/** 字段是否受部件类型条件约束的检查。 */
describe('kind 条件挂得到', () => {
  /** 验证直接关联类型条件的字段通过检查。 */
  it('直接挂的挂得到', () => {
    expect(fieldsWithoutKindCondition(part())).toEqual([])
  })

  /** 验证通过条件链间接关联类型条件的字段通过检查。 */
  it('沿 when 链上溯挂得到', () => {
    const chained = part({
      fields: [
        { key: 'on', label: '开', type: 'boolean', default: false },
        {
          key: 'size',
          label: '大小',
          type: 'number',
          default: 1,
          when: { key: 'on', in: [true] },
        },
      ],
    })

    expect(fieldsWithoutKindCondition(chained)).toEqual([])
  })

  /** 验证缺少类型条件约束的字段被检出。 */
  it('手写的字段绕开 defineCardPart 时逮得住', () => {
    const raw: CardPartDefinition = {
      ...part(),
      fields: [{ key: 'meter-color', label: '颜色', type: 'color' }],
    }

    expect(fieldsWithoutKindCondition(raw)).toEqual(['meter-color'])
  })

  /** 验证条件形成环路的字段被判定为未关联类型条件且不会死循环。 */
  it('条件成环时判成挂不到，而不是转不出来', () => {
    const looped: CardPartDefinition = {
      ...part(),
      fields: [
        {
          key: 'meter-a',
          label: 'A',
          type: 'boolean',
          when: { key: 'meter-b', in: [true] },
        },
        {
          key: 'meter-b',
          label: 'B',
          type: 'boolean',
          when: { key: 'meter-a', in: [true] },
        },
      ],
    }

    expect(fieldsWithoutKindCondition(looped)).toEqual(['meter-a', 'meter-b'])
  })
})
