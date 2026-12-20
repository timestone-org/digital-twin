/**
 * @fileoverview 校验构成环图扇区数据层：列表归一化、逐片状态判定、占比计算、文案格式、空态及绑定派生信息。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  ariaSummaryOf,
  buildSliceViews,
  emptyStateOf,
  PIE_EMPTY_TEXT,
  PIE_ZERO_TEXT,
  readPieFormat,
  readSliceItems,
  signatureOf,
  SLICE_ITEMS_KEY,
  SLICE_NOTES,
  SLICE_SLOT_KEY,
  sliceFieldKey,
  sliceRowCounts,
  sliceRowLabels,
  type SliceView,
} from '../../../src/modules/pie-chart/slices'

/** 逐槽元信息映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

// 测试用三片扇区配置
const THREE = [
  { name: '光伏', unit: 'kWh' },
  { name: '市电', unit: 'kWh' },
  { name: '储能', unit: 'kWh' },
]

/**
 * 构造按扇区顺序排列的读数列表。
 * @param numbers 各扇区读数
 */
function readings(...numbers: unknown[]): unknown {
  return numbers.map((value) => ({ value }))
}

/**
 * 生成指定数量的全正常槽位元信息映射。
 * @param count 槽位数量
 */
function allOk(count: number): Slots {
  const slots: Slots = {}
  for (let index = 0; index < count; index += 1) {
    slots[sliceFieldKey(index)] = { state: 'ok' }
  }
  return slots
}

/**
 * 构建扇区视图列表。
 * @param config 环图配置对象
 * @param rows 原始读数行列表
 * @param slots 可选的逐槽状态元信息
 */
function build(
  config: Record<string, unknown>,
  rows: unknown,
  slots?: Slots,
): SliceView[] {
  return buildSliceViews({ config, rows, slots })
}

/** 扇区配置归一化与槽位键格式测试。 */
describe('扇区列表的归一化', () => {
  /** 校验非法数组返回空列表且脏行补齐默认值。 */
  it('非数组给空列表，脏行补默认而不丢行', () => {
    expect(readSliceItems('不是数组')).toEqual([])
    expect(readSliceItems([null, { name: ' 光伏 ' }])).toEqual([
      { name: '', color: '', unit: '', precision: null },
      { name: '光伏', color: '', unit: '', precision: null },
    ])
  })

  /** 校验单位保留原始空格且小数位解析数字字符串。 */
  it('单位不去首尾空格，小数位收数字串', () => {
    const items = readSliceItems([{ unit: '° C', precision: '3' }])

    expect(items[0]?.unit).toBe('° C')
    expect(items[0]?.precision).toBe(3)
  })

  /** 校验整块默认单位为空串且默认小数位为两位。 */
  it('整块的单位与小数位缺省是空单位与两位', () => {
    expect(readPieFormat({})).toEqual({ unit: '', precision: 2 })
    expect(readPieFormat({ unit: 'kW', precision: 0 })).toEqual({
      unit: 'kW',
      precision: 0,
    })
  })

  /** 校验扇区子槽键名按索引拼接。 */
  it('子槽的 fieldKey 按文档序拼', () => {
    expect(sliceFieldKey(2)).toBe(`${SLICE_SLOT_KEY}[2].value`)
  })
})

/** 逐片绑定与读数状态判定测试。 */
describe('逐片四档', () => {
  /** 校验未绑定来源的扇区被排除。 */
  it('没配来源的那几片整片不进输出，图例也无从列它', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: THREE },
      readings(10, undefined, 30),
      {
        [sliceFieldKey(0)]: { state: 'ok' },
        [sliceFieldKey(2)]: { state: 'ok' },
      },
    )

    expect(views.map((view) => view.index)).toEqual([0, 2])
  })

  /** 校验等待与错误状态各自标注原因并置空数值。 */
  it('等首帧与取不到都列名字，各带各的后缀且不进扇区', () => {
    const views = build({ [SLICE_ITEMS_KEY]: THREE }, readings(10), {
      [sliceFieldKey(0)]: { state: 'ok' },
      [sliceFieldKey(1)]: { state: 'pending' },
      [sliceFieldKey(2)]: { state: 'error', message: '点位已删除' },
    })

    expect(views.map((view) => view.legendName)).toEqual([
      '光伏',
      `市电（${SLICE_NOTES.pending}）`,
      `储能（${SLICE_NOTES.error}）`,
    ])
    expect(views.map((view) => view.value)).toEqual([10, null, null])
  })

  /** 校验非有限数值按无读数处理。 */
  it('说是 ok 却没有有限数时按无读数处理，不伪造 0', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: [THREE[0]] },
      readings(Number.NaN),
      allOk(1),
    )

    expect(views[0]?.note).toBe(SLICE_NOTES.missing)
    expect(views[0]?.value).toBeNull()
  })

  /** 校验负值扇区剔除并在图例标注负值说明。 */
  it('负值整片剔除并在图例上说明，不取绝对值混进去', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: THREE },
      readings(60, -40, 40),
      allOk(3),
    )

    expect(views[1]?.legendName).toBe(`市电（${SLICE_NOTES.negative}）`)
    expect(views[1]?.value).toBeNull()
    expect(views.map((view) => view.share)).toEqual([60, null, 40])
  })

  /** 校验缺乏槽位元信息时按数值是否存在判定状态。 */
  it('没下发逐槽结论时按「有没有值」判，设计态因此照画', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: THREE },
      readings(10, undefined, 30),
    )

    expect(views.map((view) => view.index)).toEqual([0, 2])
    expect(views.map((view) => view.state)).toEqual(['ok', 'ok'])
  })
})

/** 扇区占比归一化计算测试。 */
describe('占比', () => {
  /** 校验占比分母仅包含当前有效扇区。 */
  it('分母只算当前可画的那几片', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: THREE },
      readings(30, 10, undefined),
      {
        [sliceFieldKey(0)]: { state: 'ok' },
        [sliceFieldKey(1)]: { state: 'ok' },
        [sliceFieldKey(2)]: { state: 'pending' },
      },
    )

    expect(views.map((view) => view.share)).toEqual([75, 25, null])
    expect(views.map((view) => view.shareText)).toEqual(['75%', '25%', ''])
  })

  /** 校验全零读数时占比返回空值。 */
  it('全是 0 时算不出占比，也不伪造一个平均数', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: [THREE[0], THREE[1]] },
      readings(0, 0),
      allOk(2),
    )

    expect(views.map((view) => view.share)).toEqual([null, null])
    expect(views.map((view) => view.value)).toEqual([0, 0])
  })
})

/** 扇区显示文案、占位名与重名去重测试。 */
describe('文案', () => {
  /** 校验逐片单位与小数位覆盖整块默认配置。 */
  it('逐片的单位与小数位压过整块那一份', () => {
    const views = build(
      {
        unit: 'kWh',
        precision: 0,
        [SLICE_ITEMS_KEY]: [
          { name: '光伏' },
          { name: '水耗', unit: 't', precision: 2 },
        ],
      },
      readings(420.6, 3.145),
      allOk(2),
    )

    expect(views.map((view) => view.text)).toEqual(['421kWh', '3.15t'])
  })

  /** 校验未命名扇区生成占位名且重名扇区追加后缀。 */
  it('没起名的那几片按「第 N 片」称呼，重名的按出现序去重', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: [{}, { name: '光伏' }, { name: '光伏' }] },
      readings(1, 2, 3),
      allOk(3),
    )

    expect(views.map((view) => view.legendName)).toEqual([
      '第 1 片',
      '光伏',
      '光伏#1',
    ])
  })

  /** 校验无读数扇区文本为空字符串。 */
  it('画不出来的那几片读数是空串，不留一个「—」冒充读数', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: [THREE[0]] },
      readings(undefined),
      {
        [sliceFieldKey(0)]: { state: 'pending' },
      },
    )

    expect(views[0]?.text).toBe('')
  })
})

/** 渲染签名、读屏摘要与上抛值派生测试。 */
describe('派生出去的那几样', () => {
  /** 校验签名随状态和读数变化而更新。 */
  it('签名含状态与读数，值一变它就变', () => {
    const config = { [SLICE_ITEMS_KEY]: [THREE[0]] }
    const before = signatureOf(build(config, readings(10), allOk(1)))
    const after = signatureOf(build(config, readings(11), allOk(1)))

    expect(before).not.toBe(after)
    expect(signatureOf(build(config, readings(10), allOk(1)))).toBe(before)
  })

  /** 校验读屏摘要包含名称、读数及占比信息。 */
  it('读屏摘要逐片报名字、读数与占比', () => {
    const summary = ariaSummaryOf(
      build(
        { [SLICE_ITEMS_KEY]: [THREE[0], THREE[1]] },
        readings(75, 25),
        allOk(2),
      ),
    )

    expect(summary).toContain('共 2 片')
    expect(summary).toContain('光伏 75')
    expect(summary).toContain('占比 75%')
  })

  /** 校验无绑定扇区时读屏摘要返回空串。 */
  it('一片都没配来源时读屏摘要给空串，壳据此省掉整个属性', () => {
    expect(ariaSummaryOf([])).toBe('')
  })

  /** 校验读屏摘要同样播报异常无读数扇区原因。 */
  it('没读数的那几片也报进读屏摘要：图例关得掉，读屏这一面关不掉', () => {
    const summary = ariaSummaryOf(
      build({ [SLICE_ITEMS_KEY]: THREE }, readings(75, 25, 1), {
        [sliceFieldKey(0)]: { state: 'ok' },
        [sliceFieldKey(1)]: { state: 'ok' },
        [sliceFieldKey(2)]: { state: 'error' },
      }),
    )

    expect(summary).toContain('另有 1 片没有读数')
    expect(summary).toContain(`储能（${SLICE_NOTES.error}）`)
  })

  /** 校验所有已绑定扇区均无读数时摘要给出提示与原因。 */
  it('一片都画不出来但配了来源时也报一句，不留一个没名字的图形', () => {
    const summary = ariaSummaryOf(
      build({ [SLICE_ITEMS_KEY]: [THREE[0]] }, readings(1), {
        [sliceFieldKey(0)]: { state: 'pending' },
      }),
    )

    expect(summary).toContain('暂无可显示的扇区')
    expect(summary).toContain(SLICE_NOTES.pending)
  })

  /** 校验上抛值为配置中的原始名称。 */
  it('点一片上抛的是配置里写的名称，不带去重后缀也不给占位名', () => {
    const views = build(
      { [SLICE_ITEMS_KEY]: [{}, { name: '光伏' }, { name: '光伏' }] },
      readings(1, 2, 3),
      allOk(3),
    )

    expect(views.map((view) => view.emitValue)).toEqual(['', '光伏', '光伏'])
  })
})

/** 空态判断、绑定行数与行标题派生测试。 */
describe('空态口径', () => {
  /** 校验无有效扇区时进入空态并支持自定义与回退文案。 */
  it('一片都画不出来时出空态，文案可换、清空则回落', () => {
    const config = { [SLICE_ITEMS_KEY]: THREE, emptyText: '未接点位' }
    const views = build(config, readings(1, 2, 3), {
      [sliceFieldKey(0)]: { state: 'pending' },
      [sliceFieldKey(1)]: { state: 'error' },
      [sliceFieldKey(2)]: { state: 'pending' },
    })

    expect(emptyStateOf(config, views)).toEqual({
      isEmpty: true,
      text: '未接点位',
    })
    expect(emptyStateOf({ ...config, emptyText: '   ' }, views).text).toBe(
      PIE_EMPTY_TEXT,
    )
  })

  /** 校验全零读数返回全零专属空态文案。 */
  it('读数全是 0 时另说一句：有读数，但没有分母', () => {
    const config = { [SLICE_ITEMS_KEY]: THREE }
    const views = build(config, readings(0, 0), allOk(2))

    expect(emptyStateOf(config, views)).toEqual({
      isEmpty: true,
      text: PIE_ZERO_TEXT,
    })
  })

  /** 校验至少一片有效时不判定为空态。 */
  it('接到一片就不算空，哪怕另外几片取不到', () => {
    const config = { [SLICE_ITEMS_KEY]: THREE }
    const views = build(config, readings(30, 1), {
      [sliceFieldKey(0)]: { state: 'ok' },
      [sliceFieldKey(1)]: { state: 'error' },
    })

    expect(emptyStateOf(config, views)).toEqual({ isEmpty: false, text: '' })
  })

  /** 校验无占比时读屏摘要省略占比说明。 */
  it('算不出占比时摘要只报读数', () => {
    const summary = ariaSummaryOf(
      build({ [SLICE_ITEMS_KEY]: [THREE[0]] }, readings(0), allOk(1)),
    )

    expect(summary).toContain('光伏 0')
    expect(summary).not.toContain('占比')
  })

  /** 校验绑定面板行标题与标识派生结果。 */
  it('绑点面板逐行拿得到名字与核对用的标识', () => {
    expect(
      sliceRowLabels({ [SLICE_ITEMS_KEY]: [{}, { name: '市电' }] }),
    ).toEqual({
      [sliceFieldKey(0)]: { title: '第 1 片', id: '' },
      [sliceFieldKey(1)]: { title: '市电', id: '市电' },
    })
  })

  /** 校验空扇区配置下行数仍返回零。 */
  it('一片都没有时行数也给 0，不许把键漏掉', () => {
    expect(sliceRowCounts({})).toEqual({ [SLICE_SLOT_KEY]: 0 })
    expect(sliceRowCounts({ [SLICE_ITEMS_KEY]: THREE })).toEqual({
      [SLICE_SLOT_KEY]: 3,
    })
  })

  /** 校验默认空态文案非空。 */
  it('空态兜底文案是一句现成的话', () => {
    expect(PIE_EMPTY_TEXT.length).toBeGreaterThan(0)
  })
})
