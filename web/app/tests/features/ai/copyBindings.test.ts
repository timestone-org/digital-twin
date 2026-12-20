/** @fileoverview 复制绑定计划的按名称匹配、按位置匹配、跳过原因与入参校验契约测试。 */
import { describe, expect, it } from 'vitest'
import type { BindingView } from '@dt/contracts'

import type { BindingRowInput } from '@/features/ai/bindingReport'
import {
  copyMatchOf,
  planCopyBindings,
  type CopySide,
} from '@/features/ai/copyBindings'

/**
 * 构造绑定行输入样例。
 * @param slotKey 槽位键名
 * @param index 行序号
 * @param label 行显示名称
 */
function row(slotKey: string, index: number, label: string): BindingRowInput {
  return {
    slotKey,
    index,
    fieldKey: `${slotKey}[${index}].value`,
    label,
    entityId: `${slotKey}-${index}`,
  }
}

/**
 * 构造已绑定 OPC-UA 点位的视图样例。
 * @param fieldKey 绑定字段键
 * @param nodeKey 点位键
 */
function bound(fieldKey: string, nodeKey: string): BindingView {
  return {
    id: `b-${fieldKey}-${nodeKey}`,
    fieldKey,
    sourceKind: 'opcua',
    nodeKey,
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
  }
}

// 复制绑定来源侧测试样例
const FROM: CopySide = {
  rows: [
    row('itemValues', 0, '温度'),
    row('itemValues', 1, '压力'),
    row('itemValues', 2, '流量'),
  ],
  bindings: [
    bound('itemValues[0].value', 's:t1'),
    bound('itemValues[1].value', 's:p1'),
    bound('itemValues[2].value', 's:f1'),
  ],
}

// 行序调整后的目标侧测试样例
const SHUFFLED: CopySide = {
  rows: [
    row('itemValues', 0, '压力'),
    row('itemValues', 1, '温度'),
    row('itemValues', 2, '流量'),
  ],
  bindings: [],
}

/**
 * 生成从默认来源到指定目标的复制绑定计划。
 * @param to 目标侧行表与绑定
 * @param match 对齐方式
 */
function plan(to: CopySide, match: 'by_label' | 'by_index' = 'by_label') {
  return planCopyBindings({ from: FROM, to, match, isDryRun: false })
}

/** 按名称对齐的复制绑定测试。 */
describe('按名字对齐', () => {
  /** 验证目标行序调整后仍按名称准确匹配。 */
  it('目标行序被调过时照样接对实体，而不是按行号硬抄', () => {
    const found = plan(SHUFFLED)
    const pairs = found.copied.map((one) => [one.from_field_key, one.node_key])
    expect(pairs).toEqual([
      ['itemValues[0].value', 's:t1'],
      ['itemValues[1].value', 's:p1'],
      ['itemValues[2].value', 's:f1'],
    ])
    expect(found.copied[0]?.to_field_key).toBe('itemValues[1].value')
  })

  /** 验证目标缺失同名行时记入跳过列表。 */
  it('目标处没有同名的行时进 skipped，不退回按行号', () => {
    const found = plan({
      rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '电压')],
      bindings: [],
    })
    expect(found.copied.map((one) => one.from_field_key)).toEqual([
      'itemValues[0].value',
    ])
    expect(found.skipped).toEqual([
      {
        from_field_key: 'itemValues[1].value',
        reason: '目标中未找到同名数据行。',
      },
      {
        from_field_key: 'itemValues[2].value',
        reason: '目标中未找到同名数据行。',
      },
    ])
  })

  /** 验证目标存在重复同名行时跳过并给出原因。 */
  it('目标那侧有两行同名时不猜，两边都说得出为什么', () => {
    const found = plan({
      rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '温度')],
      bindings: [],
    })
    expect(found.copied).toEqual([])
    expect(found.skipped[0]?.reason).toBe(
      '目标中存在同名数据行，无法确定复制位置。',
    )
  })

  /** 验证来源侧多行同名且均已绑定时跳过并给出原因。 */
  it('源那侧两行同名且都接了东西时同样不猜', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '温度')],
        bindings: [
          bound('itemValues[0].value', 's:t1'),
          bound('itemValues[1].value', 's:t2'),
        ],
      },
      to: { rows: [row('itemValues', 0, '温度')], bindings: [] },
      match: 'by_label',
      isDryRun: false,
    })
    expect(found.copied).toEqual([])
    expect(found.skipped).toHaveLength(2)
    expect(found.skipped[0]?.reason).toBe(
      '来源中存在同名数据行，无法确定复制来源。',
    )
  })

  /** 验证仅一条同名来源行已绑定时正常匹配。 */
  it('同名的另一行没接过东西就不算含糊，照抄得了', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '温度')],
        bindings: [bound('itemValues[0].value', 's:t1')],
      },
      to: { rows: [row('itemValues', 0, '温度')], bindings: [] },
      match: 'by_label',
      isDryRun: false,
    })
    expect(found.copied).toHaveLength(1)
    expect(found.skipped).toEqual([])
  })

  /** 验证来源行缺少名称时跳过并说明原因。 */
  it('源这一行没有名字时按名字对不上，说清楚是为什么', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '  ')],
        bindings: [bound('itemValues[0].value', 's:t1')],
      },
      to: { rows: [row('itemValues', 0, '温度')], bindings: [] },
      match: 'by_label',
      isDryRun: false,
    })
    expect(found.skipped[0]?.reason).toBe('当前行缺少名称，无法按名称匹配。')
  })

  /** 验证多子槽数组重排后按槽与子槽准确匹配。 */
  it('多子槽数组按槽与子槽区分同名行，目标重排后各子槽照样精准对应', () => {
    /**
     * 构造带子槽名的绑定行输入样例。
     * @param slotKey 槽位键名
     * @param index 行序号
     * @param sub 子槽键名
     * @param label 行显示名称
     */
    const multiRow = (
      slotKey: string,
      index: number,
      sub: string,
      label: string,
    ): BindingRowInput => ({
      slotKey,
      index,
      fieldKey: `${slotKey}[${index}].${sub}`,
      label,
      entityId: `${slotKey}-${index}`,
    })
    const found = planCopyBindings({
      from: {
        rows: [
          multiRow('cardValues', 0, 'value', '温度'),
          multiRow('cardValues', 0, 'aux', '温度'),
          multiRow('cardValues', 1, 'value', '压力'),
          multiRow('cardValues', 1, 'aux', '压力'),
        ],
        bindings: [
          bound('cardValues[0].value', 's:t1'),
          bound('cardValues[0].aux', 's:t1_aux'),
          bound('cardValues[1].value', 's:p1'),
          bound('cardValues[1].aux', 's:p1_aux'),
        ],
      },
      to: {
        rows: [
          multiRow('cardValues', 0, 'value', '压力'),
          multiRow('cardValues', 0, 'aux', '压力'),
          multiRow('cardValues', 1, 'value', '温度'),
          multiRow('cardValues', 1, 'aux', '温度'),
        ],
        bindings: [],
      },
      match: 'by_label',
      isDryRun: false,
    })
    expect(found.skipped).toEqual([])
    expect(
      found.copied.map((one) => [
        one.from_field_key,
        one.to_field_key,
        one.node_key,
      ]),
    ).toEqual([
      ['cardValues[0].value', 'cardValues[1].value', 's:t1'],
      ['cardValues[0].aux', 'cardValues[1].aux', 's:t1_aux'],
      ['cardValues[1].value', 'cardValues[0].value', 's:p1'],
      ['cardValues[1].aux', 'cardValues[0].aux', 's:p1_aux'],
    ])
  })

  /** 验证同名行不会跨不同槽位匹配。 */
  it('不同槽键即使行名相同也不跨槽照抄', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '温度')],
        bindings: [bound('itemValues[0].value', 's:t1')],
      },
      to: { rows: [row('gaugeValues', 0, '温度')], bindings: [] },
      match: 'by_label',
      isDryRun: false,
    })
    expect(found.copied).toEqual([])
    expect(found.skipped).toEqual([
      {
        from_field_key: 'itemValues[0].value',
        reason: '目标中未找到同名数据行。',
      },
    ])
  })
})

/** 按行号对齐的复制绑定测试。 */
describe('按行号对齐', () => {
  /** 验证多子槽按位置对齐时各子槽独立计数。 */
  it('多子槽按位置对齐时各子槽各自计数，不跨子槽错位', () => {
    /**
     * 构造带子槽名的绑定行输入样例。
     * @param slotKey 槽位键名
     * @param index 行序号
     * @param sub 子槽键名
     * @param label 行显示名称
     */
    const multiRow = (
      slotKey: string,
      index: number,
      sub: string,
      label: string,
    ): BindingRowInput => ({
      slotKey,
      index,
      fieldKey: `${slotKey}[${index}].${sub}`,
      label,
      entityId: `${slotKey}-${index}`,
    })
    const found = planCopyBindings({
      from: {
        rows: [
          multiRow('flowValues', 2, 'intensity', '冷媒1'),
          multiRow('flowValues', 2, 'active', '冷媒1'),
        ],
        bindings: [bound('flowValues[2].active', 's:f1_on')],
      },
      to: {
        rows: [
          multiRow('flowValues', 5, 'intensity', '冷媒2'),
          multiRow('flowValues', 5, 'active', '冷媒2'),
        ],
        bindings: [],
      },
      match: 'by_index',
      isDryRun: false,
    })
    expect(found.skipped).toEqual([])
    expect(found.copied).toEqual([
      expect.objectContaining({
        from_field_key: 'flowValues[2].active',
        to_field_key: 'flowValues[5].active',
        node_key: 's:f1_on',
      }),
    ])
  })
  /** 验证按槽内相对顺序匹配不同文档序的行。 */
  it('数的是「本槽里的第几个」，两个实体的文档序差着也对得上', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('panelValues', 3, 'A 板 · 温度')],
        bindings: [bound('panelValues[3].value', 's:t1')],
      },
      to: { rows: [row('panelValues', 7, 'B 板 · 温度')], bindings: [] },
      match: 'by_index',
      isDryRun: false,
    })
    expect(found.copied[0]?.to_field_key).toBe('panelValues[7].value')
    expect(found.copied[0]?.matched_by).toBe('by_index')
  })

  /** 验证位置计数包含未绑定空行。 */
  it('序号数的是整张行表，空行不许让其后每一行错开一格', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '压力')],
        bindings: [bound('itemValues[1].value', 's:p1')],
      },
      to: {
        rows: [row('itemValues', 0, '甲'), row('itemValues', 1, '乙')],
        bindings: [],
      },
      match: 'by_index',
      isDryRun: false,
    })
    expect(found.copied[0]?.to_field_key).toBe('itemValues[1].value')
  })

  /** 验证不同槽位不会按位置互相匹配。 */
  it('不同槽的第 0 行是两个不相干的实体，不许互相对上', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '温度')],
        bindings: [bound('itemValues[0].value', 's:t1')],
      },
      to: { rows: [row('gaugeValues', 0, '温度')], bindings: [] },
      match: 'by_index',
      isDryRun: false,
    })
    expect(found.copied).toEqual([])
    expect(found.skipped[0]?.reason).toBe(
      '目标槽位的行数不足，无法按位置匹配。',
    )
  })
})

/** 复制绑定候选筛选、覆盖标记与试算测试。 */
describe('抄什么、标什么', () => {
  /** 验证未绑定来源行不会进入复制或跳过列表。 */
  it('源那边没接数据源的行不算候选，也不进 skipped', () => {
    const found = planCopyBindings({
      from: {
        rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '压力')],
        bindings: [bound('itemValues[0].value', 's:t1')],
      },
      to: {
        rows: [row('itemValues', 0, '温度'), row('itemValues', 1, '压力')],
        bindings: [],
      },
      match: 'by_label',
      isDryRun: false,
    })
    expect(found.copied).toHaveLength(1)
    expect(found.skipped).toEqual([])
  })

  /** 验证目标行已有绑定时标记为覆盖。 */
  it('盖掉目标已有绑定时标出来', () => {
    const found = plan({
      rows: [row('itemValues', 0, '温度')],
      bindings: [bound('itemValues[0].value', 's:old')],
    })
    expect(found.copied[0]?.is_overwrite).toBe(true)
  })

  /** 验证目标行为空时覆盖标记为假。 */
  it('目标那一行原本空着就不是覆盖', () => {
    expect(plan(SHUFFLED).copied[0]?.is_overwrite).toBe(false)
  })

  /** 验证试算模式仍输出完整复制计划并保留试算标记。 */
  it('只看不动手时照样把要抄的算出来，并标着是试算', () => {
    const found = planCopyBindings({
      from: FROM,
      to: SHUFFLED,
      match: 'by_label',
      isDryRun: true,
    })
    expect(found.is_dry_run).toBe(true)
    expect(found.copied).toHaveLength(3)
  })
})

/** 对齐方式参数解析测试。 */
describe('对齐方式入参', () => {
  /** 验证未传对齐方式时默认为按名称匹配。 */
  it('不给就按名字', () => {
    expect(copyMatchOf(undefined)).toBe('by_label')
    expect(copyMatchOf(null)).toBe('by_label')
  })

  /** 验证支持传入按位置匹配模式。 */
  it('认得出的两种照收', () => {
    expect(copyMatchOf('by_index')).toBe('by_index')
  })

  /** 验证未知对齐方式会抛出错误。 */
  it('认不出的直说，不默默当成按名字', () => {
    expect(() => copyMatchOf('by_name')).toThrow('by_name')
  })
})
