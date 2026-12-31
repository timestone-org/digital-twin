/**
 * @fileoverview 验证信息卡片单格取值的四档状态、值类型格式化、值规则着色、渐变文字条件与涨跌对比契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  buildCardCells,
  CARD_ITEMS_KEY,
  CARD_SLOT_KEY,
  cardFieldKey,
  IC_CELL_VAR_NAMES,
  readCardItems,
  type CardCell,
} from '../../../src/modules/info-card/cells'

/**
 * 生成单个配置格在给定读数与卡片配置下的视图对象。
 * @param item 格配置项
 * @param raw 注入的原始读数记录
 * @param config 卡片级配置
 */
function cellOf(
  item: Record<string, unknown>,
  raw: Record<string, unknown> | undefined = undefined,
  config: Record<string, unknown> = {},
): CardCell {
  const [cell] = buildCardCells({
    config: { ...config, [CARD_ITEMS_KEY]: [item] },
    rows: raw === undefined ? [] : [raw],
    slots: undefined,
  })
  if (cell === undefined) throw new Error('这条用例本该摊出一格')
  return cell
}

/**
 * 生成带逐槽状态结论的单个格视图对象。
 * @param slot 槽位状态元数据
 * @param raw 注入的原始读数记录
 * @param item 格配置项
 * @param config 卡片级配置
 */
function slotCell(
  slot: ModuleSlotMeta | undefined,
  raw: Record<string, unknown> | undefined = undefined,
  item: Record<string, unknown> = { label: '一号机', unit: 'kW' },
  config: Record<string, unknown> = {},
): CardCell {
  const [cell] = buildCardCells({
    config: { ...config, [CARD_ITEMS_KEY]: [item] },
    rows: raw === undefined ? [] : [raw],
    slots: slot === undefined ? {} : { [cardFieldKey(0, 'value')]: slot },
  })
  if (cell === undefined) throw new Error('这条用例本该摊出一格')
  return cell
}

/** 验证格列表的归一化行为。 */
describe('格列表的归一化', () => {
  /** 验证脏行占位且非数组输入返回空列表。 */
  it('缺什么补什么，脏行也占一格——丢一格会让它之后每条绑定改喂另一格', () => {
    expect(readCardItems(['不是对象', null]).length).toBe(2)
    expect(readCardItems('不是数组')).toEqual([])
  })

  /** 验证空配置项补全后的默认值契约。 */
  it('每一项的缺省与参考仓逐项对齐', () => {
    expect(readCardItems([{}])[0]).toEqual({
      label: '',
      unit: '',
      precision: 1,
      kind: 'number',
      trueText: '运行',
      falseText: '停止',
      trueColor: '',
      falseColor: '',
      emoji: '',
      icon: '',
      color: '',
      emitValue: '',
    })
  })

  /** 验证小数位夹取范围且保留单位原有空白。 */
  it('小数位取整并夹到 [0,6]，单位一个空格都不许 trim', () => {
    const items = readCardItems([
      { precision: -3, unit: '° C' },
      { precision: 9.7 },
    ])

    expect(items[0]?.precision).toBe(0)
    expect(items[0]?.unit).toBe('° C')
    expect(items[1]?.precision).toBe(6)
  })

  /** 验证非法值类型回退为数值档。 */
  it('值类型只认白名单，认不出的回落数值档', () => {
    expect(readCardItems([{ valueKind: 'text' }])[0]?.kind).toBe('text')
    expect(readCardItems([{ valueKind: 'nope' }])[0]?.kind).toBe('number')
  })

  /** 验证未解析的素材引用返回空字符串而普通路径保留。 */
  it('素材引用没装解析器时给空串，不把 asset: 原样漏进 img', () => {
    expect(readCardItems([{ icon: 'asset:abc' }])[0]?.icon).toBe('')
    expect(readCardItems([{ icon: '/logo.png' }])[0]?.icon).toBe('/logo.png')
  })
})

/** 验证子槽键拼接格式。 */
describe('子槽键两侧对得上', () => {
  /** 验证槽键、下标与字段名按约定拼接。 */
  it('槽键与下标拼成绑定那一侧的 fieldKey', () => {
    expect(cardFieldKey(2, 'aux')).toBe(`${CARD_SLOT_KEY}[2].aux`)
  })
})

/** 验证数据格四档状态判别与提示文案。 */
describe('四档状态', () => {
  /** 验证缺失槽位状态时判定为未绑定。 */
  it('没下发逐槽结论时只看有没有值：没有就是没配来源', () => {
    expect(slotCell(undefined).state).toBe('unbound')
  })

  /** 验证存在其他槽位状态但当前格缺失时判定为未绑定。 */
  it('下发了结论但这一格没有槽，就是没配来源', () => {
    const cell = buildCardCells({
      config: { [CARD_ITEMS_KEY]: [{ label: '一号机' }] },
      rows: [{ value: 12 }],
      slots: { [cardFieldKey(9, 'value')]: { state: 'ok' } },
    })[0]

    expect(cell?.state).toBe('unbound')
  })

  /** 验证等待首帧与未绑定使用同一占位符。 */
  it('等首帧与没配来源显示的是同一个占位符', () => {
    const pending = slotCell({ state: 'pending' })
    const unbound = slotCell(undefined)

    expect(pending.text).toBe(unbound.text)
    expect(pending.text).toBe('—')
  })

  /** 验证等待首帧与未绑定通过状态与原因文案区分。 */
  it('两档只有 state 与那一句话不同——屏上全靠颜色与透明度分开', () => {
    const pending = slotCell({ state: 'pending' })
    const unbound = slotCell(undefined)

    expect([pending.state, unbound.state]).toEqual(['pending', 'unbound'])
    expect(pending.reason).toBe('已绑定，正在等待首个读数')
    expect(unbound.reason).toBe('当前数据格未绑定数据来源')
  })

  /** 验证读取失败时附加后端提供的错误原因。 */
  it('取不到那一档把取数侧给的原因缀在后面', () => {
    const cell = slotCell({ state: 'error', message: '点位不存在' })

    expect(cell.state).toBe('error')
    expect(cell.reason).toBe('读取失败：点位不存在')
  })

  /** 验证读取失败且无详情时仅显示基础提示。 */
  it('取不到但没给原因时只留那一句话', () => {
    expect(slotCell({ state: 'error' }).reason).toBe('读取失败')
  })

  /** 验证仅在正常有值状态下输出单位。 */
  it('单位只在有值那一档画——「— kV」看着像是有读数的', () => {
    expect(slotCell({ state: 'pending' }).unit).toBe('')
    expect(slotCell({ state: 'ok' }, { value: 3 }).unit).toBe('kW')
  })

  /** 验证正常有值状态不包含提示原因。 */
  it('有值那一档不给原因，鼠标停上去不该冒出一句话', () => {
    expect(slotCell({ state: 'ok' }, { value: 3 }).reason).toBe('')
  })

  /** 验证无槽位元数据但存在读数时按正常态展示。 */
  it('没下发结论但注入了值时按有值算：设计态画布走这条', () => {
    expect(cellOf({ label: '一号机' }, { value: 0 }).state).toBe('ok')
    expect(cellOf({ label: '一号机' }, { value: 0 }).text).toBe('0')
  })
})

/** 验证数值、开关量与文本三种值类型的格式化与着色。 */
describe('三种值类型', () => {
  /** 验证数值默认按精度格式化且不启用千分位。 */
  it('数值档按小数位取最多几位，缺省不带千分位', () => {
    expect(cellOf({ precision: 1 }, { value: 1234.56 }).text).toBe('1234.6')
  })

  /** 验证千分位与固定小数位可独立或叠加生效。 */
  it('千分位与固定小数位各管一件事，可以叠', () => {
    const grouped = cellOf(
      { precision: 1 },
      { value: 1234 },
      { thousands: true },
    )
    const fixed = cellOf(
      { precision: 2 },
      { value: 1234 },
      { thousands: true, fixedDecimals: true },
    )

    expect(grouped.text).toBe('1,234')
    expect(fixed.text).toBe('1,234.00')
  })

  /** 验证数值 0 正常显示而非占位符。 */
  it('真实 0 显 0，不显占位符', () => {
    expect(cellOf({ precision: 0 }, { value: 0 }).text).toBe('0')
  })

  /** 验证开关量兼容数字 0/1 与布尔值映射。 */
  it('开关量认数值 0/1，不是只认 JSON 布尔', () => {
    expect(cellOf({ valueKind: 'boolean' }, { value: 1 }).text).toBe('运行')
    expect(cellOf({ valueKind: 'boolean' }, { value: 0 }).text).toBe('停止')
    expect(cellOf({ valueKind: 'boolean' }, { value: true }).text).toBe('运行')
  })

  /** 验证开关量支持自定义真假文案。 */
  it('开关量的两句话可以改', () => {
    const cell = cellOf(
      { valueKind: 'boolean', trueText: '合闸', falseText: '分闸' },
      { value: 0 },
    )

    expect(cell.text).toBe('分闸')
  })

  /** 验证开关量遇到未知取值时原样展示。 */
  it('开关量收到认不出的值时照实显示，不静默说成「停止」', () => {
    expect(cellOf({ valueKind: 'boolean' }, { value: '检修' }).text).toBe(
      '检修',
    )
  })

  /** 验证开关量真假配色优先于逐格固定色。 */
  it('开关量真假值可单独配色，且压过逐格固定色', () => {
    const item = {
      valueKind: 'boolean',
      color: '#edfaff',
      trueText: '▶ 运行',
      falseText: '■ 停机',
      trueColor: ' var(--state-success) ',
      falseColor: ' var(--state-danger) ',
    }

    expect(cellOf(item, { value: 1 }).vars['--ic-cell-color']).toBe(
      'var(--state-success)',
    )
    expect(cellOf(item, { value: true }).vars['--ic-cell-color']).toBe(
      'var(--state-success)',
    )
    expect(cellOf(item, { value: 0 }).vars['--ic-cell-color']).toBe(
      'var(--state-danger)',
    )
    expect(cellOf(item, { value: false }).vars['--ic-cell-color']).toBe(
      'var(--state-danger)',
    )
  })

  /** 验证开关量缺失对应配色、未知值或非正常态时不应用真假配色。 */
  it('开关量单边未配色、收到未知文案或非正常态时回退固定色而不伪装状态色', () => {
    const partial = {
      valueKind: 'boolean',
      color: '#edfaff',
      trueColor: 'var(--state-success)',
    }
    expect(cellOf(partial, { value: 0 }).vars['--ic-cell-color']).toBe(
      '#edfaff',
    )
    expect(
      cellOf(
        {
          valueKind: 'boolean',
          color: '#edfaff',
          trueColor: 'var(--state-success)',
          falseColor: 'var(--state-danger)',
        },
        { value: '检修' },
      ).vars['--ic-cell-color'],
    ).toBe('#edfaff')

    const broken = slotCell(
      { state: 'error', message: '断线' },
      { value: 1 },
      {
        valueKind: 'boolean',
        trueColor: 'var(--state-success)',
        falseColor: 'var(--state-danger)',
      },
    )
    expect(broken.vars['--ic-cell-color']).toBeUndefined()
  })

  /** 验证非开关量值类型忽略真假值配色配置。 */
  it('非开关量档忽略真假值配色', () => {
    const numeric = cellOf(
      {
        valueKind: 'number',
        trueColor: 'var(--state-success)',
        falseColor: 'var(--state-danger)',
      },
      { value: 1 },
    )
    expect(numeric.vars['--ic-cell-color']).toBeUndefined()
  })

  /** 验证开关量真假值配色生效时禁用渐变填充。 */
  it('开关量真假值配色生效时停用渐变，避免覆盖状态色', () => {
    const cell = cellOf(
      {
        valueKind: 'boolean',
        trueColor: 'var(--state-success)',
        falseColor: 'var(--state-danger)',
      },
      { value: 1 },
      { valueFill: 'gradient', textPlainFallback: false },
    )

    expect(cell.vars['--ic-cell-color']).toBe('var(--state-success)')
    expect(cell.gradient).toBe(false)
  })

  /** 验证卡片级开关量颜色可作为逐格颜色缺省兜底且受陈旧状态约束。 */
  it('卡片级开关量颜色在逐格未配色时兜底生效，逐格配置优先，陈旧读数不套用', () => {
    const fallback = {
      booleanColors: {
        trueColor: 'var(--state-success)',
        falseColor: 'var(--state-danger)',
      },
    }
    const baseItem = { valueKind: 'boolean', color: '#edfaff' }

    expect(
      cellOf(baseItem, { value: true }, fallback).vars['--ic-cell-color'],
    ).toBe('var(--state-success)')
    expect(
      cellOf(baseItem, { value: 0 }, fallback).vars['--ic-cell-color'],
    ).toBe('var(--state-danger)')
    expect(
      cellOf(
        { ...baseItem, trueColor: 'var(--accent-primary)' },
        { value: true },
        fallback,
      ).vars['--ic-cell-color'],
    ).toBe('var(--accent-primary)')
    expect(
      cellOf(
        baseItem,
        { value: false },
        { booleanColors: { trueColor: 'var(--state-success)' } },
      ).vars['--ic-cell-color'],
    ).toBe('#edfaff')

    const stale = slotCell(
      { state: 'ok', isStale: true },
      { value: true },
      { valueKind: 'boolean', trueColor: 'var(--state-success)' },
      fallback,
    )
    expect(stale.vars['--ic-cell-color']).toBeUndefined()
  })

  /** 验证文本档原样输出不做数字格式化。 */
  it('文本档不做数字格式化——那一档装的是原样上墙的字', () => {
    expect(
      cellOf({ valueKind: 'text', precision: 1 }, { value: 1.2345 }).text,
    ).toBe('1.2345')
    expect(cellOf({ valueKind: 'text' }, { value: '东南风' }).text).toBe(
      '东南风',
    )
  })

  /** 验证数值档收到字符串时原样展示。 */
  it('数值档收到字符串时照实显示原文', () => {
    expect(cellOf({}, { value: '离线' }).text).toBe('离线')
  })

  /** 验证数值档收到布尔值时原样展示。 */
  it('数值档收到布尔时也照实显示，不静默算成 0/1', () => {
    expect(cellOf({}, { value: true }).text).toBe('true')
    expect(cellOf({}, { value: false }).text).toBe('false')
  })

  /** 验证槽位正常但缺少对应读数时显示占位符。 */
  it('槽说有值、注入袋里却没有这一格时退回占位符', () => {
    const cell = slotCell({ state: 'ok' }, {}, { label: '一号机', unit: 'kW' })

    expect(cell.state).toBe('ok')
    expect(cell.text).toBe('—')
  })

  /** 验证自定义占位符生效且空白输入回退默认值。 */
  it('占位符可配，留空回落全平台那一个', () => {
    expect(cellOf({}, {}, { emptyText: '无' }).text).toBe('无')
    expect(cellOf({}, {}, { emptyText: '   ' }).text).toBe('—')
  })
})

/** 验证值规则命中逻辑与逐格纯色优先级。 */
describe('值规则与逐格纯色', () => {
  const rules = [
    { op: 'gte', value: 90, level: 'danger', label: '超限', blink: true },
    { op: 'gte', value: 70, level: 'warning', color: 'var(--state-warning)' },
  ]

  /** 验证按声明顺序命中首条符合条件的高危规则。 */
  it('命中高危那一条：声明序取首个，高危在前', () => {
    const cell = cellOf({}, { value: 95 }, { rules })

    expect(cell.label).toBe('超限')
    expect(cell.labelIsHit).toBe(true)
    expect(cell.blink).toBe(true)
    expect(cell.vars['--ic-cell-color']).toBe('var(--state-danger)')
  })

  /** 验证规则自定义色覆盖级别默认语义色。 */
  it('规则自带的颜色盖掉语义色', () => {
    expect(cellOf({}, { value: 75 }, { rules }).vars['--ic-cell-color']).toBe(
      'var(--state-warning)',
    )
  })

  /** 验证未命中规则时不写入颜色变量。 */
  it('没命中就没有颜色键，由样式表的兜底接手', () => {
    const cell = cellOf({}, { value: 10 }, { rules })

    expect(cell.vars['--ic-cell-color']).toBeUndefined()
    expect(cell.labelIsHit).toBe(false)
  })

  /** 验证规则命中色优先于逐格静态色。 */
  it('命中色压过逐格静态色——静态色是身份，告警是此刻的事实', () => {
    const cell = cellOf(
      { color: 'var(--accent-secondary)' },
      { value: 95 },
      { rules },
    )

    expect(cell.vars['--ic-cell-color']).toBe('var(--state-danger)')
  })

  /** 验证未命中规则时保留逐格静态色。 */
  it('没命中时逐格静态色照旧染这一格', () => {
    const cell = cellOf(
      { color: 'var(--accent-secondary)' },
      { value: 1 },
      { rules },
    )

    expect(cell.vars['--ic-cell-color']).toBe('var(--accent-secondary)')
  })

  /** 验证仅数值档执行值规则评估。 */
  it('只有数值档评估规则：文本与开关量命中不了阈值', () => {
    const text = cellOf({ valueKind: 'text' }, { value: 95 }, { rules })
    const flag = cellOf({ valueKind: 'boolean' }, { value: 95 }, { rules })

    expect(text.blink).toBe(false)
    expect(flag.vars['--ic-cell-color']).toBeUndefined()
  })

  /** 验证非正常读数状态下不评估值规则。 */
  it('没有读数时一律不判规则：凭空一个颜色等于宣布「一切正常」', () => {
    const cell = slotCell(
      { state: 'error' },
      { value: 95 },
      { valueKind: 'number' },
    )

    expect(cell.vars['--ic-cell-color']).toBeUndefined()
    expect(cell.dot).toBeNull()
  })

  /** 验证命中文案覆盖原标签而空文案保留原标签。 */
  it('命中文案顶掉行内标签，没有文案时标签原样留着', () => {
    expect(cellOf({ label: '出水温度' }, { value: 95 }, { rules }).label).toBe(
      '超限',
    )
    expect(cellOf({ label: '出水温度' }, { value: 75 }, { rules }).label).toBe(
      '出水温度',
    )
  })
})

/** 验证状态点显示条件与配色。 */
describe('状态点', () => {
  const rules = [{ op: 'gt', value: 1, level: 'info', label: '' }]

  /** 验证自动模式下仅在规则命中时输出状态点。 */
  it('命中时才画点：没有判据就连「正常」都不该说', () => {
    const on = cellOf({}, { value: 9 }, { rules, statusDot: 'auto' })
    const miss = cellOf({}, { value: 0 }, { rules, statusDot: 'auto' })

    expect(on.dot).toEqual({ level: 'info', text: '提示' })
    expect(miss.dot).toBeNull()
  })

  /** 验证关闭状态点时即使命中规则也不输出。 */
  it('不画那一档命中了也不画', () => {
    expect(
      cellOf({}, { value: 9 }, { rules, statusDot: 'none' }).dot,
    ).toBeNull()
  })

  /** 验证状态点颜色跟随命中规则而非逐格静态色。 */
  it('点的颜色跟命中的那条规则，不跟逐格静态色', () => {
    const cell = cellOf(
      { color: 'var(--accent-secondary)' },
      { value: 9 },
      {
        rules: [
          { op: 'gt', value: 1, level: 'info', color: 'var(--state-warning)' },
        ],
        statusDot: 'auto',
      },
    )

    expect(cell.vars['--ic-dot-color']).toBe('var(--state-warning)')
    expect(cell.dot?.text).toBe('提示')
  })
})

/** 验证渐变文字启用的全部前置条件。 */
describe('渐变文字的四个前提', () => {
  const on = { valueFill: 'gradient' }

  /** 验证四个前提全部满足时启用渐变。 */
  it('四个都成立才渐变', () => {
    expect(cellOf({}, { value: 12 }, on).gradient).toBe(true)
  })

  /** 验证未开启渐变填充时不启用渐变。 */
  it('没开渐变档就不渐变', () => {
    expect(cellOf({}, { value: 12 }).gradient).toBe(false)
  })

  /** 验证存在纯色覆盖时禁用渐变。 */
  it('这一格有纯色覆盖时不渐变——告警色会被 background-clip 洗掉', () => {
    const byItem = cellOf({ color: 'var(--state-info)' }, { value: 12 }, on)
    const byRule = cellOf(
      {},
      { value: 12 },
      { ...on, rules: [{ op: 'gt', value: 1 }] },
    )

    expect(byItem.gradient).toBe(false)
    expect(byRule.gradient).toBe(false)
  })

  /** 验证文本值在默认回退开关开启时不启用渐变。 */
  it('没资格用数字字体的值不渐变', () => {
    expect(
      cellOf({ valueKind: 'text' }, { value: '东南风' }, on).gradient,
    ).toBe(false)
  })

  /** 验证关闭文本纯色回退后文本值可启用渐变。 */
  it('关掉「文本值回退纯色」之后文本值也吃渐变', () => {
    const cell = cellOf(
      { valueKind: 'text' },
      { value: '东南风' },
      { ...on, textPlainFallback: false },
    )

    expect(cell.gradient).toBe(true)
    expect(cell.digit).toBe(true)
  })

  /** 验证非正常读数状态不启用渐变。 */
  it('没有读数那一档不渐变：四档只靠颜色分得开', () => {
    const cell = slotCell({ state: 'pending' }, undefined, {})

    expect(cell.gradient).toBe(false)
  })
})

/** 验证涨跌对比块的显示、算法与趋势配色。 */
describe('涨跌块', () => {
  const shown = { compare: { show: true } }

  /** 验证未开启对比时不输出涨跌块。 */
  it('没开对比就不画', () => {
    expect(cellOf({}, { value: 12, aux: 10 }).compare).toBeNull()
  })

  /** 验证当前值或对比值缺失时不输出涨跌块。 */
  it('当前值与对比值任一缺席都不画', () => {
    expect(cellOf({}, { value: 12 }, shown).compare).toBeNull()
    expect(cellOf({}, { aux: 10 }, shown).compare).toBeNull()
  })

  /** 验证百分比对比模式下上涨显示上箭头与百分比。 */
  it('百分比档：涨用实心上箭头', () => {
    const cell = cellOf({ precision: 1 }, { value: 12, aux: 10 }, shown)

    expect(cell.compare).toEqual({
      dir: 'up',
      arrow: '▲',
      text: '20%',
      label: '',
    })
  })

  /** 验证绝对差值模式复用读数精度与千分位配置。 */
  it('绝对差值档按读数自己的小数位与千分位格式化', () => {
    const cell = cellOf(
      { precision: 0 },
      { value: 12000, aux: 10000 },
      { thousands: true, compare: { show: true, mode: 'delta' } },
    )

    expect(cell.compare?.text).toBe('2,000')
  })

  /** 验证同时显示差值与百分比的格式。 */
  it('两样都要那一档把百分比括起来', () => {
    const cell = cellOf(
      { precision: 0 },
      { value: 12, aux: 10 },
      { compare: { show: true, mode: 'both' } },
    )

    expect(cell.compare?.text).toBe('2 (20%)')
  })

  /** 验证对比基数为 0 时回退显示绝对差值。 */
  it('百分比档基数为 0 时回退显绝对差值，不留空', () => {
    const cell = cellOf({ precision: 0 }, { value: 12, aux: 0 }, shown)

    expect(cell.compare?.text).toBe('12')
  })

  /** 验证默认口径下下跌显示下箭头与危险色。 */
  it('跌是空心下箭头，配色是坏的那一头', () => {
    const cell = cellOf({}, { value: 8, aux: 10 }, shown)

    expect(cell.compare?.dir).toBe('down')
    expect(cell.compare?.arrow).toBe('▼')
    expect(cell.vars['--ic-trend']).toBe('var(--state-danger)')
  })

  /** 验证开启趋势反转后下跌使用成功色。 */
  it('下降为好那一档把好坏反过来', () => {
    const cell = cellOf(
      {},
      { value: 8, aux: 10 },
      { compare: { show: true, invertTrend: true } },
    )

    expect(cell.vars['--ic-trend']).toBe('var(--state-success)')
  })

  /** 验证默认口径下上涨使用成功色。 */
  it('涨在缺省口径下是好的', () => {
    expect(cellOf({}, { value: 12, aux: 10 }, shown).vars['--ic-trend']).toBe(
      'var(--state-success)',
    )
  })

  /** 验证持平显示中性色与横线符号。 */
  it('持平是中性色加一道横线', () => {
    const cell = cellOf({}, { value: 10, aux: 10 }, shown)

    expect(cell.compare?.dir).toBe('flat')
    expect(cell.compare?.arrow).toBe('—')
    expect(cell.vars['--ic-trend']).toBe('var(--text-secondary)')
  })

  /** 验证对比注脚文案原样透传。 */
  it('注脚原样带出来', () => {
    const cell = cellOf(
      {},
      { value: 12, aux: 10 },
      {
        compare: { show: true, label: '较上期' },
      },
    )

    expect(cell.compare?.label).toBe('较上期')
  })

  /** 验证非正常读数状态下不输出涨跌块与趋势色变量。 */
  it('没有读数那一档不画涨跌块', () => {
    const [cell] = buildCardCells({
      config: { [CARD_ITEMS_KEY]: [{}], compare: { show: true } },
      rows: [{ value: 12, aux: 10 }],
      slots: { [cardFieldKey(0, 'value')]: { state: 'error' } },
    })

    expect(cell?.compare).toBeNull()
    expect(cell?.vars['--ic-trend']).toBeUndefined()
  })
})

/** 验证格键稳定性、索引顺序、逐格 CSS 变量与联动值。 */
describe('格的键与逐格变量', () => {
  /** 验证重排配置后同一逻辑格的键保持不变。 */
  it('键由格身份派生，不含下标——重排配置时同一逻辑格的键不变', () => {
    const cells = buildCardCells({
      config: { [CARD_ITEMS_KEY]: [{ label: '甲' }, { label: '乙' }] },
      rows: [],
      slots: undefined,
    })
    const swapped = buildCardCells({
      config: { [CARD_ITEMS_KEY]: [{ label: '乙' }, { label: '甲' }] },
      rows: [],
      slots: undefined,
    })

    expect(cells[0]?.key).toBe(swapped[1]?.key)
  })

  /** 验证完全相同配置的两格仍生成不同键。 */
  it('两格完全同配置时仍得到不同的键', () => {
    const cells = buildCardCells({
      config: { [CARD_ITEMS_KEY]: [{ label: '甲' }, { label: '甲' }] },
      rows: [],
      slots: undefined,
    })

    expect(cells[0]?.key).not.toBe(cells[1]?.key)
  })

  /** 验证格索引与配置文档顺序一致。 */
  it('下标是文档序，取绑定槽与派生行都靠它', () => {
    const cells = buildCardCells({
      config: { [CARD_ITEMS_KEY]: [{}, {}, {}] },
      rows: [],
      slots: undefined,
    })

    expect(cells.map((cell) => cell.index)).toEqual([0, 1, 2])
  })

  /** 验证全部逐格变量名均可按契约输出。 */
  it('三个逐格变量全都摊得出来，一个都不是写死的名字', () => {
    const cell = cellOf(
      {},
      { value: 95, aux: 10 },
      {
        rules: [{ op: 'gt', value: 1, level: 'danger' }],
        statusDot: 'auto',
        compare: { show: true },
      },
    )

    expect(
      IC_CELL_VAR_NAMES.filter((name) => cell.vars[name] === undefined),
    ).toEqual([])
  })

  /** 验证无状态修饰的普通格不注入多余 CSS 变量。 */
  it('什么都没有的格一个变量都不注入', () => {
    expect(cellOf({}, { value: 1 }).vars).toEqual({})
  })

  /** 验证联动值去除首尾空白并默认空串。 */
  it('联动值原样带出来，空串 = 点了不上抛', () => {
    expect(cellOf({ emitValue: ' a ' }, {}).emitValue).toBe('a')
    expect(cellOf({}, {}).emitValue).toBe('')
  })
})
