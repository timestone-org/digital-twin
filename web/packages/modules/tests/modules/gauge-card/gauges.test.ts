/**
 * @fileoverview 验证仪表卡片取值层的归一化、四档状态、格式切换、刻度与目标标记契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  buildGaugeViews,
  gaugeFieldKey,
  gaugeState,
  GAUGE_ITEMS_KEY,
  GAUGE_SLOT_KEY,
  GAUGE_STATE_CLASS,
  readGaugeItems,
  reasonOf,
  type GaugeView,
} from '../../../src/modules/gauge-card/gauges'

/**
 * 生成默认仪表条目配置。
 * @param over 覆盖的条目字段
 */
function item(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { label: '主蒸汽压力', unit: 'kW', min: 0, max: 100, ...over }
}

/**
 * 构建整组仪表视图模型。
 * @param config 覆盖的模块配置
 * @param rows 原始行读数
 * @param slots 槽位状态元信息
 */
function build(
  config: Record<string, unknown>,
  rows: unknown = [],
  slots?: Record<string, ModuleSlotMeta>,
): GaugeView[] {
  return buildGaugeViews({ config, rows, slots })
}

/**
 * 构建并返回首个仪表视图模型。
 * @param config 覆盖的模块配置
 * @param rows 原始行读数
 * @param slots 槽位状态元信息
 */
function only(
  config: Record<string, unknown>,
  rows: unknown = [],
  slots?: Record<string, ModuleSlotMeta>,
): GaugeView {
  const views = build(config, rows, slots)
  const view = views[0]
  if (view === undefined) throw new Error('这一块一个仪表都没摊出来')
  return view
}

/**
 * 构建单仪表、单读数与指定状态的视图模型。
 * @param over 覆盖的模块配置
 * @param value 主读数值
 * @param state 槽位状态
 */
function one(
  over: Record<string, unknown> = {},
  value: unknown = 42,
  state: ModuleSlotMeta['state'] = 'ok',
): GaugeView {
  return only({ ...over, [GAUGE_ITEMS_KEY]: [item()] }, [{ value }], {
    [gaugeFieldKey(0, 'value')]: { state },
  })
}

/** 校验仪表绑定槽字段键拼接格式。 */
describe('绑定槽的键', () => {
  /** 校验字段键由槽键、下标与子槽键拼接而成。 */
  it('槽键与子槽拼成 fieldKey，绑点面板与取值两侧共用这一份', () => {
    expect(gaugeFieldKey(2, 'value')).toBe(`${GAUGE_SLOT_KEY}[2].value`)
    expect(gaugeFieldKey(0, 'aux')).toBe(`${GAUGE_SLOT_KEY}[0].aux`)
  })
})

/** 校验仪表条目列表的容错与字段归一化规则。 */
describe('仪表列表的归一化', () => {
  /** 校验异常条目保留占位并补齐默认值。 */
  it('脏行不丢、只补默认——丢一行会让它之后每一条绑定改喂另一个仪表', () => {
    const items = readGaugeItems([null, { label: '流量' }, 7])

    expect(items).toHaveLength(3)
    expect(items[1]?.label).toBe('流量')
  })

  /** 校验量程与目标解析数字字符串并保留空目标为 null。 */
  it('量程与目标收数字字符串，留空时目标是 null 而不是零', () => {
    const parsed = readGaugeItems([{ min: '10', max: '50', target: '30' }])[0]

    expect(parsed).toMatchObject({ min: 10, max: 50, target: 30 })
    expect(readGaugeItems([{}])[0]).toMatchObject({
      min: 0,
      max: 100,
      target: null,
    })
  })

  /** 校验单位保留原始空格而标签去除首尾空格。 */
  it('单位不 trim——带空格是用户显式的排版意图', () => {
    expect(readGaugeItems([{ unit: '° C' }])[0]?.unit).toBe('° C')
    expect(readGaugeItems([{ label: '  锅炉  ' }])[0]?.label).toBe('锅炉')
  })

  /** 校验小数位取整并钳制在零到六之间。 */
  it('小数位取整并夹进零到六位，越界会让格式化当场抛', () => {
    expect(readGaugeItems([{ precision: 2.6 }])[0]?.precision).toBe(3)
    expect(readGaugeItems([{ precision: -1 }])[0]?.precision).toBe(0)
    expect(readGaugeItems([{ precision: 99 }])[0]?.precision).toBe(6)
  })
})

/** 校验四档状态判定、占位符、修饰类与原因文案。 */
describe('四档状态', () => {
  /** 校验存在槽位元信息时直接遵循其状态。 */
  it('逐槽结论说了算，三档各自照搬', () => {
    expect(gaugeState({ state: 'pending' }, undefined, true)).toBe('pending')
    expect(gaugeState({ state: 'error' }, undefined, true)).toBe('error')
    expect(gaugeState({ state: 'ok' }, 1, true)).toBe('ok')
  })

  /** 校验存在元信息集合但缺少该槽时判定为未绑定。 */
  it('下发了结论却没有这一槽的，就是没配来源', () => {
    expect(gaugeState(undefined, undefined, true)).toBe('unbound')
  })

  /** 校验未下发元信息集合时依据数值存在性判定状态。 */
  it('压根没下发结论时退回「有没有值」——设计态画布与独立挂载走这里', () => {
    expect(gaugeState(undefined, undefined, false)).toBe('unbound')
    expect(gaugeState(undefined, 0, false)).toBe('ok')
  })

  /** 校验未绑定与等待状态共用占位符但使用不同修饰类。 */
  it('没配来源与等首帧显示同一个占位符，只靠修饰类分开', () => {
    const unbound = one({}, undefined, 'pending')
    const config = { [GAUGE_ITEMS_KEY]: [item()] }
    const nobody = only(config, [], {})

    expect(unbound.text).toBe('—')
    expect(nobody.text).toBe('—')
    expect(GAUGE_STATE_CLASS[unbound.state]).toBe('gc-value--pending')
    expect(GAUGE_STATE_CLASS[nobody.state]).toBe('gc-value--unbound')
  })

  /** 校验各状态返回各自对应的提示文案。 */
  it('两档的原因是两句不同的话，完整原因挂 title', () => {
    expect(reasonOf('unbound', undefined)).toBe('当前仪表未绑定数据来源')
    expect(reasonOf('pending', undefined)).toBe('已绑定，正在等待首个读数')
    expect(reasonOf('ok', undefined)).toBe('')
  })

  /** 校验错误状态提示包含取数侧返回的失败信息。 */
  it('取不到那一档带上取数侧给的原因', () => {
    expect(reasonOf('error', { state: 'error', message: '点位已下线' })).toBe(
      '读取失败：点位已下线',
    )
  })

  /** 校验正常状态不附加多余修饰类而错误状态返回错误类。 */
  it('有值那一档的修饰类是空串——正常读数不该多挂一个类', () => {
    expect(GAUGE_STATE_CLASS.ok).toBe('')
    expect(GAUGE_STATE_CLASS.error).toBe('gc-value--error')
  })

  /** 校验非正常状态不输出单位、填充与胶囊信息。 */
  it('非有值档一律不画单位、不画填充、不画 pill', () => {
    const view = one({}, undefined, 'error')

    expect(view.unit).toBe('')
    expect(view.fill).toBe('')
    expect(view.pillText).toBe('')
    expect(view.percent).toBeNull()
  })

  /** 校验自定义占位符覆盖默认破折号文本。 */
  it('自定义占位符顶掉那一横，四档共用同一个字', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], emptyText: '待接入' },
      [],
      {},
    )

    expect(view.text).toBe('待接入')
  })
})

/** 校验读数经量程归一化为填充比例与路径偏移的规则。 */
describe('量程到填充这条链', () => {
  /** 校验正常读数映射为百分比、填充串与偏移量。 */
  it('读数落在量程里就是那个百分比，填充串直接给模板', () => {
    const view = one()

    expect(view.percent).toBe(42)
    expect(view.fill).toBe('42%')
    expect(view.dashOffset).toBe(58)
  })

  /** 校验零读数时填充字符串为空且偏移量为全长。 */
  it('真实百分之零整条填充不渲染——只把宽设成零会留一小截带辉光的色块', () => {
    const view = one({}, 0)

    expect(view.percent).toBe(0)
    expect(view.fill).toBe('')
    expect(view.dashOffset).toBe(100)
  })

  /** 校验超出量程的读数在两端钳制。 */
  it('超出量程两端各夹一次，弧不会画到缺口外面去', () => {
    expect(one({}, 500).fill).toBe('100%')
    expect(one({}, -20).fill).toBe('')
  })

  /** 校验非法量程返回空百分比与空填充。 */
  it('量程非法时百分比给 null，不伪造一个零', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ min: 100, max: 100 })] },
      [{ value: 50 }],
      { [gaugeFieldKey(0, 'value')]: { state: 'ok' } },
    )

    expect(view.percent).toBeNull()
    expect(view.fill).toBe('')
  })
})

/** 校验四种读数显示模式与千分位格式开关。 */
describe('读数四档', () => {
  /**
   * 构造指定读数显示模式的模块配置。
   * @param readout 读数显示模式
   */
  const config = (readout: string): Record<string, unknown> => ({
    [GAUGE_ITEMS_KEY]: [item()],
    readout,
  })
  const frame = [{ value: 42 }]
  const slots = { [gaugeFieldKey(0, 'value')]: { state: 'ok' as const } }

  /** 校验原始值模式输出数值与单位。 */
  it('原始值档写值、带单位', () => {
    const view = only(config('value'), frame, slots)

    expect(view.text).toBe('42')
    expect(view.percentText).toBe('')
    expect(view.unit).toBe('kW')
  })

  /** 校验百分比模式仅输出百分比且不附带单位。 */
  it('量程百分比档写百分比、不写单位——百分比没有 kW', () => {
    const view = only(config('percent'), frame, slots)

    expect(view.text).toBe('42%')
    expect(view.unit).toBe('')
  })

  /** 校验组合模式同时输出数值、单位与百分比文本。 */
  it('值加百分比档把百分比缀在单位之后，两段各自成件', () => {
    const view = only(config('both'), frame, slots)

    expect(view.text).toBe('42')
    expect(view.percentText).toBe('(42%)')
    expect(view.unit).toBe('kW')
  })

  /** 校验隐藏模式在有值时清空文本与单位。 */
  it('不显示那一档有值时整段空着，单位也不落单', () => {
    const view = only(config('none'), frame, slots)

    expect(view.text).toBe('')
    expect(view.unit).toBe('')
  })

  /** 校验隐藏模式在无值时仍保留状态占位符。 */
  it('不显示那一档没有值时仍给占位符——四档状态不许被一个开关关没', () => {
    const view = only(config('none'), [], {})

    expect(view.text).toBe('—')
  })

  /** 校验千分位开关控制读数中的千位分隔符。 */
  it('千分位跟着开关走，关了就连分隔符也不写', () => {
    const grouped = only(
      { [GAUGE_ITEMS_KEY]: [item({ max: 20000 })] },
      [{ value: 12386 }],
      slots,
    )
    const plain = only(
      { [GAUGE_ITEMS_KEY]: [item({ max: 20000 })], thousands: false },
      [{ value: 12386 }],
      slots,
    )

    expect(grouped.text).toBe('12,386')
    expect(plain.text).toBe('12386')
  })
})

/** 校验万单位格式化阈值与小数位一致性。 */
describe('「万」格式与它的门槛', () => {
  const slots = { [gaugeFieldKey(0, 'value')]: { state: 'ok' as const } }
  const scale = { wanFormat: true, wanDigits: 2, ticks: true, tickCount: 4 }

  /** 校验大量程下读数、刻度与目标统一转换为万单位。 */
  it('量程上界够一万时读数、刻度与目标标签一起换成万', () => {
    const view = only(
      {
        [GAUGE_ITEMS_KEY]: [item({ max: 50000, target: 40000 })],
        scale,
        targetMark: true,
      },
      [{ value: 12386 }],
      slots,
    )

    expect(view.text).toBe('1.24万')
    expect(view.ticks.map((tick) => tick.label)).toEqual([
      '0.00万',
      '1.67万',
      '3.33万',
      '5.00万',
    ])
    expect(view.target?.label).toBe('计划4.00万')
  })

  /** 校验小量程下读数与刻度统一回落原始单位。 */
  it('量程上界不到一万时这一个仪表整体回落——小量程走万会让刻度全塌成零点零万', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ max: 100 })], scale },
      [{ value: 42 }],
      slots,
    )

    expect(view.text).toBe('42')
    expect(view.ticks.map((tick) => tick.label)).toEqual([
      '0',
      '33',
      '67',
      '100',
    ])
  })

  /** 校验刻度与胶囊文本复用同一万单位小数位配置。 */
  it('刻度与 pill 共用一份小数位，同一张卡上不许两套口径', () => {
    const view = only(
      {
        [GAUGE_ITEMS_KEY]: [item({ max: 50000 })],
        scale: { ...scale, wanDigits: 1 },
      },
      [{ value: 12386 }],
      slots,
    )

    expect(view.ticks[3]?.label).toBe('5.0万')
    expect(view.pillText).toContain('1.2万')
  })
})

/** 校验刻度位置、对齐偏移、数量钳制与格式联动。 */
describe('刻度', () => {
  const slots = { [gaugeFieldKey(0, 'value')]: { state: 'ok' as const } }

  /** 校验关闭千分位开关时刻度同样不输出分隔符。 */
  it('刻度跟读数共用千分位开关，关了刻度也不写分隔符', () => {
    const view = only(
      {
        [GAUGE_ITEMS_KEY]: [item({ max: 20000 })],
        scale: { ticks: true, tickCount: 4 },
        thousands: false,
      },
      [{ value: 15000 }],
      slots,
    )

    expect(view.text).toBe('15000')
    expect(view.ticks.map((tick) => tick.label)).toEqual([
      '0',
      '6667',
      '13333',
      '20000',
    ])
  })

  /** 校验默认关闭刻度时返回空列表。 */
  it('关着的时候一根都不给', () => {
    expect(one().ticks).toEqual([])
  })

  /** 校验四个刻度在量程内均匀分布并包含首尾端点。 */
  it('四根等距，首尾各占一端', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], scale: { ticks: true, tickCount: 4 } },
      [{ value: 42 }],
      slots,
    )

    expect(view.ticks.map((tick) => Math.round(tick.percent))).toEqual([
      0, 33, 67, 100,
    ])
    expect(view.ticks.map((tick) => tick.label)).toEqual([
      '0',
      '33',
      '67',
      '100',
    ])
  })

  /** 校验首末刻度使用贴边对齐偏移而中间刻度居中对齐。 */
  it('首末两根换对齐基准，否则居中的那一半会溢出卡片被裁掉', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], scale: { ticks: true, tickCount: 4 } },
      [{ value: 42 }],
      slots,
    )

    expect(view.ticks.map((tick) => tick.shift)).toEqual([
      '0',
      '-50%',
      '-50%',
      '-100%',
    ])
  })

  /** 校验刻度数量被钳制到合法区间并容忍非法输入。 */
  it('根数夹进区间：一根会让分母变零，整排刻度全是 NaN 而模板照画', () => {
    /**
     * 计算指定刻度数量输入下实际生成的刻度数。
     * @param ticks 原始刻度数量配置
     */
    const count = (ticks: unknown): number =>
      only(
        {
          [GAUGE_ITEMS_KEY]: [item()],
          scale: { ticks: true, tickCount: ticks },
        },
        [{ value: 42 }],
        slots,
      ).ticks.length

    expect(count(1)).toBe(2)
    expect(count(99)).toBe(8)
    expect(count('x')).toBe(4)
  })

  /** 校验无读数时仍依据量程生成刻度。 */
  it('刻度只由量程推出来，没有读数时照画——它是表盘本身，不是读数', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], scale: { ticks: true, tickCount: 2 } },
      [],
      {},
    )

    expect(view.ticks.map((tick) => tick.label)).toEqual(['0', '100'])
  })
})

/** 校验量程端点文案输出开关。 */
describe('量程端点', () => {
  /** 校验开启时输出量程上下界而关闭时返回空。 */
  it('关着不给，开了给两头的字', () => {
    expect(one().range).toBeNull()
    expect(
      only(
        {
          [GAUGE_ITEMS_KEY]: [item({ min: 10, max: 90 })],
          scale: { showRange: true },
        },
        [],
        {},
      ).range,
    ).toEqual({ min: '10', max: '90' })
  })
})

/** 校验目标标记的开关、动态槽优先级与边界处理。 */
describe('目标标记', () => {
  const slots = { [gaugeFieldKey(0, 'value')]: { state: 'ok' as const } }

  /** 校验关闭目标标记开关时不生成标记。 */
  it('开关关着就不画，哪怕配了目标', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })], targetMark: false },
      [{ value: 42 }],
      slots,
    )

    expect(view.target).toBeNull()
  })

  /** 校验省略开关时默认启用目标标记。 */
  it('省略 targetMark 时遵循 manifest 默认开启目标标记', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })] },
      [{ value: 42 }],
      slots,
    )

    expect(view.target).toEqual({
      percent: 80,
      label: '计划80',
      shift: '-50%',
    })
  })

  /** 校验目标标记位置按量程归一化并拼接默认标签。 */
  it('落点走量程归一，标签是前缀加目标值', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })], targetMark: true },
      [{ value: 42 }],
      slots,
    )

    expect(view.target).toEqual({
      percent: 80,
      label: '计划80',
      shift: '-50%',
    })
  })

  /** 校验动态目标槽位值覆盖静态目标配置。 */
  it('绑了目标槽就顶掉行内那个静态值——设定值改了墙上跟着变', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })], targetMark: true },
      [{ value: 42, aux: 30 }],
      {
        ...slots,
        [gaugeFieldKey(0, 'aux')]: { state: 'ok' },
      },
    )

    expect(view.target?.percent).toBe(30)
  })

  /** 校验动态目标槽位失败时不回退静态目标并透出原因。 */
  it('目标槽已绑定但取值失败时不回退行内静态目标', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })], targetMark: true },
      [{ value: 42 }],
      {
        ...slots,
        [gaugeFieldKey(0, 'aux')]: { state: 'error', message: '目标点位断连' },
      },
    )

    expect(view.target).toBeNull()
    expect(view.targetReason).toContain('目标点位断连')
  })

  /** 校验目标值位于量程两端时切换贴边对齐基准。 */
  it('目标贴到两端时换对齐基准', () => {
    /**
     * 读取指定目标值对应的水平偏移对齐方式。
     * @param target 目标数值
     */
    const at = (target: number): string | undefined =>
      only(
        { [GAUGE_ITEMS_KEY]: [item({ target })], targetMark: true },
        [{ value: 42 }],
        slots,
      ).target?.shift

    expect(at(0)).toBe('0')
    expect(at(100)).toBe('-100%')
  })

  /** 校验非法量程下不生成目标标记。 */
  it('量程非法时不画标记——伪造一个落点比不画更难发现', () => {
    const view = only(
      {
        [GAUGE_ITEMS_KEY]: [item({ min: 100, max: 100, target: 80 })],
        targetMark: true,
      },
      [{ value: 42 }],
      slots,
    )

    expect(view.target).toBeNull()
  })

  /** 校验静态与动态目标均缺失时不生成目标标记。 */
  it('两处都没有目标时不画标记，也不把标签写成一个前缀', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], targetMark: true },
      [{ value: 42 }],
      slots,
    )

    expect(view.target).toBeNull()
  })
})

/** 校验轨道内胶囊文本的完成率口径。 */
describe('轨道内的 pill', () => {
  const slots = { [gaugeFieldKey(0, 'value')]: { state: 'ok' as const } }

  /** 校验胶囊完成率允许超过百分百而填充宽度保持钳制。 */
  it('完成率可以超过一百，而填充宽度另用夹过的那个数', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })] },
      [{ value: 96 }],
      slots,
    )

    expect(view.pillText).toBe('96kW (120.0%)')
    expect(view.fill).toBe('96%')
  })

  /** 校验关闭完成率显示时仅输出数值与单位。 */
  it('关掉完成率就只剩读数与单位', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item({ target: 80 })], showPercent: false },
      [{ value: 96 }],
      slots,
    )

    expect(view.pillText).toBe('96kW')
  })

  /** 校验缺失目标时完成率回退为量程占比。 */
  it('目标缺席时完成率退回量程占比，不因为除零显成一点没完成', () => {
    const view = only({ [GAUGE_ITEMS_KEY]: [item()] }, [{ value: 96 }], slots)

    expect(view.pillText).toBe('96kW (96.0%)')
  })
})

/** 校验值规则命中对标签、颜色与闪烁的影响。 */
describe('值规则命中', () => {
  const slots = { [gaugeFieldKey(0, 'value')]: { state: 'ok' as const } }
  const rules = [
    {
      op: 'gt',
      value: 90,
      level: 'danger',
      color: 'var(--state-danger)',
      label: '超限',
      blink: true,
    },
  ]

  /** 校验命中规则时覆盖标签、注入命中色并开启闪烁。 */
  it('命中时文案顶掉标签、颜色摊进变量、跟着闪', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], rules },
      [{ value: 95 }],
      slots,
    )

    expect(view.label).toBe('超限')
    expect(view.labelIsHit).toBe(true)
    expect(view.blink).toBe(true)
    expect(view.vars['--gc-item-color']).toBe('var(--state-danger)')
  })

  /** 校验未命中规则时保留原标签且不注入颜色变量。 */
  it('没命中就用行内标签，一个变量都不注入', () => {
    const view = only(
      { [GAUGE_ITEMS_KEY]: [item()], rules },
      [{ value: 42 }],
      slots,
    )

    expect(view.label).toBe('主蒸汽压力')
    expect(view.labelIsHit).toBe(false)
    expect(view.vars).toEqual({})
  })

  /** 校验命中规则颜色优先级高于条目静态颜色。 */
  it('逐个仪表的静态色照旧注入，命中时被命中色压过去', () => {
    const config = {
      [GAUGE_ITEMS_KEY]: [item({ color: 'var(--accent-secondary)' })],
      rules,
    }

    expect(only(config, [{ value: 42 }], slots).vars['--gc-item-color']).toBe(
      'var(--accent-secondary)',
    )
    expect(only(config, [{ value: 95 }], slots).vars['--gc-item-color']).toBe(
      'var(--state-danger)',
    )
  })

  /** 校验非正常状态跳过值规则评估。 */
  it('非有值档一律不评估规则：断了的仪表不该亮成告警', () => {
    const view = only({ [GAUGE_ITEMS_KEY]: [item()], rules }, [], {})

    expect(view.blink).toBe(false)
    expect(view.vars).toEqual({})
  })
})

/** 校验仪表列表项稳定键与索引生成规则。 */
describe('列表键与文档序', () => {
  /** 校验相同配置的多项仍获得互异列表键与连续序号。 */
  it('两个完全同配置的仪表也拿到不同的键', () => {
    const views = build({ [GAUGE_ITEMS_KEY]: [item(), item()] })

    expect(views[0]?.key).not.toBe(views[1]?.key)
    expect(views.map((view) => view.index)).toEqual([0, 1])
  })

  /** 校验读数变化不影响列表项键稳定性。 */
  it('键只由身份派生，读数变了键不变', () => {
    const config = { [GAUGE_ITEMS_KEY]: [item()] }

    expect(only(config, [{ value: 1 }], {}).key).toBe(
      only(config, [{ value: 2 }], {}).key,
    )
  })

  /** 校验空或非法条目列表安全返回空数组。 */
  it('一项都没有时摊出空表，不抛', () => {
    expect(build({})).toEqual([])
    expect(build({ [GAUGE_ITEMS_KEY]: '不是数组' })).toEqual([])
  })
})
