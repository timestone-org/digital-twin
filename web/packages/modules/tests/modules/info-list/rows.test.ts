/**
 * @fileoverview 验证 info-list 行数据组装、槽位状态判定、副读数与规则求值、进度条、时刻策略、筛选排序及告警迟滞契约。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import { readListLook } from '../../../src/modules/info-list/look'
import { meterPercent } from '../../../src/modules/info-list/rowAlarm'
import { reasonOf } from '../../../src/modules/info-list/rowValue'
import {
  buildListRows,
  countMissing,
  createHoldStore,
  isRowKept,
  listFieldKey,
  listRowCounts,
  listRowLabels,
  LIST_SLOT_KEY,
  readEmptyNote,
  readExtras,
  readListItems,
  readListPolicy,
  reconcileHold,
  selectRows,
  sinceMap,
  type ListRow,
} from '../../../src/modules/info-list/rows'

const AT = 1_700_000_000_000 // 测试基准时间戳（毫秒）
const OK: ModuleSlotMeta = { state: 'ok', timestampMs: AT } // 正常槽位元信息

/** 槽位元信息映射类型。 */
type Slots = Record<string, ModuleSlotMeta>

/**
 * 构建整块列表的行视图模型列表。
 * @param config 列表配置对象
 * @param values 注入的行数据数组
 * @param slots 可选的逐槽位状态元信息
 */
function build(
  config: Record<string, unknown>,
  values: unknown,
  slots?: Slots,
): ListRow[] {
  return buildListRows({
    config,
    rows: values,
    slots,
    look: readListLook(config),
  })
}

/**
 * 构建并返回列表的首个行视图模型。
 * @param config 列表配置对象
 * @param values 注入的行数据数组
 * @param slots 可选的逐槽位状态元信息
 */
function first(
  config: Record<string, unknown>,
  values: unknown,
  slots?: Slots,
): ListRow {
  const [row] = build(config, values, slots)
  if (row === undefined) throw new Error('这一块一行都没有')
  return row
}

/**
 * 为指定行的全部给定子槽生成正常状态元信息。
 * @param index 行下标
 * @param fields 子槽键名列表
 */
function allOk(index: number, fields: readonly string[]): Slots {
  const slots: Slots = {}
  for (const field of fields) {
    slots[`${LIST_SLOT_KEY}[${index}].${field}`] = OK
  }
  return slots
}

/** 验证行配置数组归一化与字段边界夹紧。 */
describe('行配置的归一化', () => {
  /** 验证脏条目保留槽位并补充默认值。 */
  it('脏行不丢、只补默认——丢一行会让它之后每条绑定改喂另一行', () => {
    const items = readListItems([{ label: '出水' }, 'dirty', null, {}])

    expect(items).toHaveLength(4)
    expect(items[0]?.label).toBe('出水')
    expect(items[3]?.precision).toBe(1)
  })

  /** 验证单位文本保留显式空白字符。 */
  it('单位不 trim——带空格是用户显式的排版意图', () => {
    const [item] = readListItems([{ unit: '° C' }])

    expect(item?.unit).toBe('° C')
  })

  /** 验证小数位数四舍五入并夹到 0 至 6。 */
  it('小数位取整并夹到 0 到 6', () => {
    expect(readListItems([{ precision: 2.6 }])[0]?.precision).toBe(3)
    expect(readListItems([{ precision: -4 }])[0]?.precision).toBe(0)
    expect(readListItems([{ precision: 40 }])[0]?.precision).toBe(6)
  })

  /** 验证量程和目标值支持数字字符串且留空为 null。 */
  it('量程与目标留空即不判，填字符串数字也认', () => {
    const [loose] = readListItems([{ range: { min: '0', max: '100' } }])
    const [empty] = readListItems([{}])

    expect(loose?.min).toBe(0)
    expect(loose?.max).toBe(100)
    expect(loose?.target).toBeNull()
    expect(empty?.min).toBeNull()
    expect(empty?.max).toBeNull()
  })

  /** 验证扩展指标定义最多保留前三项。 */
  it('扩展指标最多三格', () => {
    const specs = readExtras({
      extras: [
        { label: '功率', unit: 'kW' },
        { label: '温度', unit: '℃' },
        { label: '流量', unit: 'm³/h' },
        { label: '多余' },
      ],
    })

    expect(specs.map((spec) => spec.label)).toEqual(['功率', '温度', '流量'])
    expect(specs[0]?.precision).toBe(1)
  })
})

/** 验证读数四种状态判定、占位符与原因提示。 */
describe('逐格四档', () => {
  const config = { items: [{ label: '出水', unit: '℃' }] }

  /** 验证未绑定状态输出占位符、空单位及绑定提示。 */
  it('没配来源那一档：占位符、不给单位、给一句去配绑定', () => {
    const row = first(config, [], {})

    expect(row.value.state).toBe('unbound')
    expect(row.value.text).toBe('—')
    expect(row.value.unit).toBe('')
    expect(row.value.reason).toContain('绑定')
  })

  /** 验证待首帧与未绑定状态共用占位符但原因文案不同。 */
  it('等首帧与没配来源显示同一个占位符，只有档不同', () => {
    const pending = first(config, [], {
      [listFieldKey(0, 'value')]: { state: 'pending' },
    })
    const unbound = first(config, [], {})

    expect(pending.value.text).toBe(unbound.value.text)
    expect(pending.value.state).toBe('pending')
    expect(pending.value.reason).not.toBe(unbound.value.reason)
  })

  /** 验证读取错误状态保留元信息中的错误原因。 */
  it('取不到那一档把取数侧给的原因带上，挂 title 才看得全', () => {
    const row = first(config, [], {
      [listFieldKey(0, 'value')]: { state: 'error', message: '通道断了' },
    })

    expect(row.value.state).toBe('error')
    expect(row.value.reason).toContain('通道断了')
  })

  /** 验证仅正常有值状态附带单位并清空原因文案。 */
  it('有值那一档才给单位——「— ℃」看着像是有读数的', () => {
    const row = first(config, [{ value: 55.25 }], allOk(0, ['value']))

    expect(row.value.state).toBe('ok')
    expect(row.value.unit).toBe('℃')
    expect(row.value.reason).toBe('')
  })

  /** 验证缺少逐槽元信息时按是否存在读数判定状态。 */
  it('运行时没下发逐槽结论时退回「有没有值」，设计态画布走这条', () => {
    const withValue = first(config, [{ value: 1 }])
    const without = first(config, [])

    expect(withValue.value.state).toBe('ok')
    expect(without.value.state).toBe('unbound')
  })
})

/** 验证数值、布尔与文本读数的展示格式化。 */
describe('读数的展示文本', () => {
  /** 验证千分位开关控制数值分组格式。 */
  it('千分位开着走分组，关掉连写', () => {
    const items = [{ label: 'a', precision: 1 }]
    const grouped = first({ items }, [{ value: 12345.67 }])
    const plain = first({ items, thousands: false }, [{ value: 12345.67 }])

    expect(grouped.value.text).toBe('12,345.7')
    expect(plain.value.text).toBe('12345.7')
  })

  /** 验证真实零值按正常读数格式化为字符 0。 */
  it('真实 0 是读数不是空', () => {
    expect(first({ items: [{}] }, [{ value: 0 }]).value.text).toBe('0')
  })

  /** 验证布尔值与非空文本原样展示而空白文本回落占位符。 */
  it('布尔与文本照实显示，不静默换成占位符', () => {
    expect(first({ items: [{}] }, [{ value: true }]).value.text).toBe('true')
    expect(first({ items: [{}] }, [{ value: '手动' }]).value.text).toBe('手动')
    expect(first({ items: [{}] }, [{ value: '  ' }]).value.text).toBe('—')
  })
})

/** 验证行名、分类标签、描述及异常槽位回退策略。 */
describe('行名、分类与描述', () => {
  /** 验证行名按绑定值、静态配置与默认序号顺序回退。 */
  it('绑定的行名优先，缺值回落配置，都没有才叫「点位 N」', () => {
    const items = [{ label: '出水' }, {}]
    const bound = build({ items }, [{ name: '一号机' }, {}])

    expect(bound[0]?.label).toBe('一号机')
    expect(bound[1]?.label).toBe('点位 2')
    expect(build({ items }, [])[0]?.label).toBe('出水')
  })

  /** 验证描述优先取绑定文本并忽略纯空白回落静态描述。 */
  it('描述同一条口径：绑定文本优先、缺值回落行内描述', () => {
    const items = [{ desc: '静态描述' }]

    expect(first({ items }, [{ text: '推送描述' }]).desc).toBe('推送描述')
    expect(first({ items }, [{ text: '  ' }]).desc).toBe('静态描述')
  })

  /** 验证分类标签与分组名原样透传到行模型。 */
  it('分类与分组原样带出来，供 tag 件与分组用', () => {
    const row = first({ items: [{ tag: '余热', group: '洗浴' }] }, [])

    expect(row.tag).toBe('余热')
    expect(row.group).toBe('洗浴')
  })

  /** 验证文本与扩展槽位异常时不回退旧值或静态配置。 */
  it('文本与扩展槽异常时不使用旧值或静态回退，正常主读数保持显示', () => {
    const row = first(
      {
        items: [{ label: '静态名称', desc: '静态描述' }],
        timeSource: 'bound',
        extras: [{ label: '功率', unit: 'kW' }],
      },
      [
        {
          value: 42,
          name: '旧名称',
          text: '旧描述',
          time: '旧时刻',
          extra1: 88,
        },
      ],
      {
        [listFieldKey(0, 'value')]: { state: 'ok' },
        [listFieldKey(0, 'name')]: { state: 'error' },
        [listFieldKey(0, 'text')]: { state: 'pending' },
        [listFieldKey(0, 'time')]: { state: 'error' },
        [listFieldKey(0, 'extra1')]: { state: 'pending' },
      },
    )

    expect(row.value.text).toBe('42')
    expect(row.label).toBe('')
    expect(row.desc).toBe('')
    expect(row.time).toBe('')
    expect(row.extras).toEqual([])
  })
})

/** 验证副读数五种数据源的取数与单位规则。 */
describe('副读数五档取的是哪一路', () => {
  const items = [{ unit: 'kWh', range: { target: 120 } }]
  const values = [{ value: 10, aux: 3.5, aux2: 66, aux3: 7, text: '待执行' }]

  /** 验证三个副读数槽位相互独立取值。 */
  it('三个副读数槽各自独立——一行最多要一个副读数加两条各自取值的条', () => {
    const slots = allOk(0, ['aux', 'aux2', 'aux3'])

    expect(first({ items, subSource: 'aux' }, values, slots).sub.text).toBe(
      '3.5',
    )
    expect(first({ items, subSource: 'aux2' }, values, slots).sub.text).toBe(
      '66',
    )
    expect(first({ items, subSource: 'aux3' }, values, slots).sub.text).toBe(
      '7',
    )
  })

  /** 验证副读数槽不继承主读数单位。 */
  it('副读数槽不套主读数的单位——那是另一种量', () => {
    const row = first({ items, subSource: 'aux' }, values, allOk(0, ['aux']))

    expect(row.sub.unit).toBe('')
  })

  /** 验证目标值来源读取行内配置并沿用主读数单位。 */
  it('目标那一档取行内配置，跟着主读数的单位走', () => {
    const row = first({ items, subSource: 'target' }, values, {})

    expect(row.sub.state).toBe('ok')
    expect(row.sub.text).toBe('120')
    expect(row.sub.unit).toBe('kWh')
  })

  /** 验证目标值未配置时判定为未绑定状态。 */
  it('目标留空 = 没配来源，不画', () => {
    const row = first({ items: [{}], subSource: 'target' }, values, {})

    expect(row.sub.state).toBe('unbound')
    expect(row.sub.text).toBe('—')
  })

  /** 验证文本副读数优先取绑定文本并支持回落静态描述。 */
  it('文本那一档取绑定文本槽，缺值回落行内描述', () => {
    const config = { items: [{ desc: '静态' }], subSource: 'text' }

    expect(first(config, values, {}).sub.text).toBe('待执行')
    expect(first(config, [{}], {}).sub.text).toBe('静态')
    expect(first({ ...config, items: [{}] }, [{}], {}).sub.state).toBe(
      'unbound',
    )
  })

  /** 验证副读数前缀标签按整块配置裁剪后透传。 */
  it('副读数前面的小字整块共用一份', () => {
    expect(first({ items, subLabel: ' 能效 ' }, values).subLabel).toBe('能效')
  })
})

/** 验证阈值规则判定来源选择及命中结果输出。 */
describe('规则判的是哪一个读数', () => {
  const rules = [{ op: 'gte', value: 50, level: 'danger', label: '超标' }]

  /** 验证默认使用主读数执行规则判定。 */
  it('缺省判主读数', () => {
    const row = first(
      { items: [{}], rules },
      [{ value: 80, aux: 1 }],
      allOk(0, ['value', 'aux']),
    )

    expect(row.level).toBe('danger')
    expect(row.alarmText).toBe('超标')
  })

  /** 验证配置判副读数时忽略主读数超限。 */
  it('切到副读数之后，主读数超了也不算', () => {
    const row = first(
      { items: [{}], rules, alarmOn: 'sub', subSource: 'aux' },
      [{ value: 80, aux: 1 }],
      allOk(0, ['value', 'aux']),
    )

    expect(row.level).toBeNull()
  })

  /** 验证判据槽位无读数时不触发规则命中。 */
  it('判据那一格没有读数时一律不判——凭空一个颜色等于宣布一切正常', () => {
    const row = first({ items: [{}], rules }, [], {})

    expect(row.level).toBeNull()
    expect(row.badge.kind).toBe('none')
  })

  /** 验证文本副读数不参与数值规则判定。 */
  it('文本那一档没有数可判', () => {
    const row = first(
      { items: [{}], rules, alarmOn: 'sub', subSource: 'text' },
      [{ text: '99' }],
      {},
    )

    expect(row.level).toBeNull()
  })

  /** 验证副读数为目标值时使用行内目标值参与判定。 */
  it('目标那一档判的是行内目标值', () => {
    const row = first(
      {
        items: [{ range: { target: 90 } }],
        rules,
        alarmOn: 'sub',
        subSource: 'target',
      },
      [],
      {},
    )

    expect(row.level).toBe('danger')
  })

  /** 验证命中规则输出闪烁标记与高于未命中行的权重。 */
  it('命中的闪烁与严重度权重都带出来，没命中排在最后', () => {
    const blinking = first(
      { items: [{}], rules: [{ op: 'gt', value: 0, blink: true }] },
      [{ value: 1 }],
    )
    const quiet = first({ items: [{}] }, [{ value: 1 }])

    expect(blinking.blink).toBe(true)
    expect(blinking.rank).toBeGreaterThan(quiet.rank)
    expect(quiet.rank).toBe(-1)
  })
})

/** 验证四种徽章种类的数据组装与颜色变量注入。 */
describe('徽章四档', () => {
  const rules = [
    { op: 'gte', value: 50, level: 'danger', label: '超标', color: '' },
  ]
  const hot = [{ value: 80, status: 3 }]

  /** 验证设备状态档仅输出映射后的状态值且文案留空。 */
  it('设备状态那一档只把状态交出去，文案由 StatusBadge 自己给', () => {
    const row = first({ items: [{}], badge: { kind: 'device' } }, hot)

    expect(row.badge.status).toBe('alarm')
    expect(row.badge.text).toBe('')
  })

  /** 验证设备状态槽位错误时回落为 unknown 并记录问题原因。 */
  it('设备状态槽取值失败时不使用旧状态', () => {
    const row = first(
      { items: [{}], badge: { kind: 'device' } },
      [{ status: 1 }],
      {
        [listFieldKey(0, 'status')]: {
          state: 'error',
          message: '状态点位断连',
        },
      },
    )

    expect(row.badge.status).toBe('unknown')
    expect(row.isAlarm).toBe(false)
    expect(row.issue?.reason).toContain('状态点位断连')
  })

  /** 验证严重度档使用严重度文案与语义状态色。 */
  it('严重度那一档画的是严重度词与语义色，不跟规则自己的颜色走', () => {
    const row = first(
      {
        items: [{}],
        badge: { kind: 'severity' },
        rules: [{ ...rules[0], color: 'var(--accent-primary)' }],
      },
      hot,
    )

    expect(row.badge.text).toBe('危急')
    expect(row.badge.color).toBe('var(--state-danger)')
  })

  /** 验证规则档使用规则文案、自定义颜色及对应变量。 */
  it('规则那一档画的是命中文案与规则自己的颜色', () => {
    const row = first(
      {
        items: [{}],
        badge: { kind: 'rule' },
        rules: [{ ...rules[0], color: 'var(--accent-primary)' }],
      },
      hot,
    )

    expect(row.badge.text).toBe('超标')
    expect(row.badge.color).toBe('var(--accent-primary)')
    expect(row.badge.vars['--il-badge-color']).toBe('var(--accent-primary)')
  })

  /** 验证命中规则缺少文案时不输出空徽章。 */
  it('规则没写文案就没有词可画，一个空框比不画更糟', () => {
    const row = first(
      { items: [{}], badge: { kind: 'rule' }, rules: [{ op: 'gt', value: 0 }] },
      hot,
    )

    expect(row.badge.kind).toBe('none')
  })

  /** 验证关闭徽章时不注入任何徽章样式变量。 */
  it('不画那一档连变量都不注入', () => {
    expect(first({ items: [{}] }, hot).badge.vars).toEqual({})
  })
})

/** 验证行告警状态布尔标记的判定依据。 */
describe('行的告警态', () => {
  /** 验证设备状态徽章模式下依设备状态判定告警态。 */
  it('接了设备状态槽的看状态', () => {
    const config = { items: [{}], badge: { kind: 'device' } }

    expect(first(config, [{ status: 3 }]).isAlarm).toBe(true)
    expect(first(config, [{ status: 1 }]).isAlarm).toBe(false)
  })

  /** 验证非设备状态模式下仅非正常命中计为告警态。 */
  it('其余档看命中的严重度，正常那一档不算告警', () => {
    const items = [{}]

    expect(
      first({ items, rules: [{ op: 'gt', value: 0, level: 'warning' }] }, [
        { value: 1 },
      ]).isAlarm,
    ).toBe(true)
    expect(
      first({ items, rules: [{ op: 'gt', value: 0, level: 'normal' }] }, [
        { value: 1 },
      ]).isAlarm,
    ).toBe(false)
  })
})

/** 验证行级颜色变量注入及优先级顺序。 */
describe('逐行注入的两个色', () => {
  /** 验证静态行色覆盖规则命中色作为行主色。 */
  it('行内静态色压过命中色去染这一行', () => {
    const row = first(
      {
        items: [{ color: 'var(--accent-secondary)' }],
        rules: [{ op: 'gt', value: 0, color: 'var(--state-danger)' }],
      },
      [{ value: 1 }],
    )

    expect(row.vars['--il-row-color']).toBe('var(--accent-secondary)')
    expect(row.vars['--il-hit-color']).toBe('var(--state-danger)')
  })

  /** 验证缺少静态行色时行主色沿用命中色。 */
  it('没有静态色时行色跟着命中色走', () => {
    const row = first(
      {
        items: [{}],
        rules: [{ op: 'gt', value: 0, color: 'var(--state-info)' }],
      },
      [{ value: 1 }],
    )

    expect(row.vars['--il-row-color']).toBe('var(--state-info)')
  })

  /** 验证静态色与命中色均为空时不注入行颜色变量。 */
  it('两样都没有就一个键都不写，由样式表的兜底接手', () => {
    expect(first({ items: [{}] }, [{ value: 1 }]).vars).toEqual({})
  })
})

/** 验证双进度条的百分比计算、填充夹紧与异常保护。 */
describe('两条进度条', () => {
  const meter = { kind: 'bar', source: 'range', label: '占比' }
  const items = [{ range: { min: 0, max: 200 } }]

  /** 验证量程模式展示真实百分比并将填充宽度夹到 100%。 */
  it('量程档按行内量程算，读数不夹、条宽夹到 100', () => {
    const row = first({ items, meter }, [{ value: 300 }])

    expect(row.meter.text).toBe('150%')
    expect(row.meter.fill).toBe('100.0%')
  })

  /** 验证无效量程边界时不计算百分比且不渲染填充条。 */
  it('量程缺上下界或上界不大于下界时算不出，也不画条', () => {
    const broken = first({ items: [{ range: { min: 5, max: 5 } }], meter }, [
      { value: 1 },
    ])

    expect(broken.meter.text).toBe('—')
    expect(broken.meter.fill).toBe('')
  })

  /** 验证全表占比以全部正数主读数之和为分母。 */
  it('全表占比的分母是全部行的正数合计', () => {
    const rows = build(
      { items: [{}, {}, {}], meter: { ...meter, source: 'share' } },
      [{ value: 30 }, { value: 10 }, { value: -5 }],
    )

    expect(rows[0]?.meter.text).toBe('75%')
    expect(rows[1]?.meter.text).toBe('25%')
    expect(rows[2]?.meter.text).toBe('0%')
  })

  /** 验证全表占比分母排除取值失败行的旧值。 */
  it('全表占比的分母排除取值失败行的旧值', () => {
    const rows = build(
      { items: [{}, {}], meter: { ...meter, source: 'share' } },
      [{ value: 90 }, { value: 10 }],
      {
        [listFieldKey(0, 'value')]: { state: 'error' },
        [listFieldKey(1, 'value')]: { state: 'ok' },
      },
    )

    expect(rows[1]?.meter.text).toBe('100%')
  })

  /** 验证全部行无主读数时不伪造 0% 占比。 */
  it('一行都没有主读数时占比算不出，不伪造 0%', () => {
    const rows = build({ items: [{}], meter: { ...meter, source: 'share' } }, [
      {},
    ])

    expect(rows[0]?.meter.text).toBe('—')
  })

  /** 验证 0% 读数显示文本但不渲染填充条。 */
  it('真实 0% 时整条填充不渲染——带辉光的一小截看着像「有一点点」', () => {
    const row = first({ items, meter }, [{ value: 0 }])

    expect(row.meter.text).toBe('0%')
    expect(row.meter.fill).toBe('')
  })

  /** 验证副读数槽来源直接将数值解释为百分比。 */
  it('副读数槽那三档把值直接当百分比', () => {
    /**
     * 读取指定副读数来源下生成的进度条百分比文案。
     * @param source 进度条数据源键
     * @param values 单行测试输入值
     */
    const pick = (source: string, values: Record<string, unknown>) =>
      first({ items: [{}], meter: { ...meter, source } }, [values]).meter.text

    expect(pick('aux', { aux: 12 })).toBe('12%')
    expect(pick('aux2', { aux2: 42.5 })).toBe('42.5%')
    expect(pick('aux3', { aux3: 7 })).toBe('7%')
    expect(pick('aux', {})).toBe('—')
  })

  /** 验证第二条进度条独立选源与标签且默认关闭。 */
  it('第二条独立选源、独立小字，缺省不画', () => {
    const both = first(
      {
        items,
        meter: { ...meter, source2: 'aux', label2: '液位' },
      },
      [{ value: 100, aux: 30 }],
    )
    const single = first({ items, meter }, [{ value: 100 }])

    expect(both.meter.label).toBe('占比')
    expect(both.meter2.label).toBe('液位')
    expect(both.meter2.text).toBe('30%')
    expect(single.meter2.show).toBe(false)
  })

  /** 验证副读数槽错误时进度条不使用旧值并记录问题。 */
  it('副读数槽取值失败时进度条不使用旧值', () => {
    const row = first(
      {
        items: [{}],
        meter: { ...meter, source2: 'aux2', label2: '液位' },
      },
      [{ aux2: 64 }],
      {
        [listFieldKey(0, 'aux2')]: {
          state: 'error',
          message: '液位点位断连',
        },
      },
    )

    expect(row.meter2.text).toBe('—')
    expect(row.meter2.fill).toBe('')
    expect(row.issue?.reason).toContain('液位点位断连')
  })

  /** 验证进度条种类为 none 时隐藏两条进度条。 */
  it('整簇不画那一档两条都不出', () => {
    const row = first({ items, meter: { kind: 'none', source2: 'aux' } }, [
      { value: 100, aux: 1 },
    ])

    expect(row.meter.show).toBe(false)
    expect(row.meter2.show).toBe(false)
  })

  /** 验证关闭百分比开关后仅保留填充宽度。 */
  it('关掉百分比读数只剩条', () => {
    const row = first({ items, meter: { ...meter, showPercent: false } }, [
      { value: 100 },
    ])

    expect(row.meter.text).toBe('')
    expect(row.meter.fill).toBe('50.0%')
  })
})

/** 验证扩展指标行的按需展示与声明数量限制。 */
describe('扩展指标行', () => {
  const config = {
    items: [{}],
    rowShape: { extras: true },
    extras: [
      { label: '功率', unit: 'kW' },
      { label: '温度', unit: '℃' },
      { label: '流量', unit: 'm³/h' },
    ],
  }

  /** 验证仅渲染有值的扩展指标且零值视作有效值。 */
  it('有值才出格，真实 0 算有值', () => {
    const row = first(config, [{ extra1: 12.34, extra2: 0 }])

    expect(row.extras.map((extra) => extra.label)).toEqual(['功率', '温度'])
    expect(row.extras[0]?.text).toBe('12.3')
    expect(row.extras[1]?.text).toBe('0')
    expect(row.extras[0]?.unit).toBe('kW')
  })

  /** 验证全部扩展槽位无数据时返回空数组。 */
  it('一格都没绑时整行不画', () => {
    expect(first(config, [{}]).extras).toEqual([])
  })

  /** 验证未声明扩展指标时不展示扩展槽数据。 */
  it('没声明扩展指标时哪个槽有值都不画', () => {
    expect(first({ items: [{}] }, [{ extra1: 1 }]).extras).toEqual([])
  })

  /** 验证实际输出扩展指标数不超过配置声明数。 */
  it('只声明一格时后两个槽有值也不画——格数由整块声明决定', () => {
    const one = {
      items: [{}],
      rowShape: { extras: true },
      extras: [{ label: '功率', unit: 'kW', precision: 0 }],
    }
    const row = first(one, [{ extra1: 5, extra2: 6, extra3: 7 }])

    expect(row.extras).toHaveLength(1)
    expect(row.extras[0]?.text).toBe('5')
  })
})

/** 验证采样、绑定与告警起始三种时刻来源语义。 */
describe('时刻三档', () => {
  const items = [{}]

  /** 验证采样模式读取槽位采样时间戳并在缺失时留空。 */
  it('采样档取的是这一槽的采样时刻，没有时刻就不画', () => {
    const sampled = first({ items }, [{ value: 1 }], allOk(0, ['value']))
    const nostamp = first({ items }, [{ value: 1 }], {
      [listFieldKey(0, 'value')]: { state: 'ok' },
    })

    expect(sampled.time).not.toBe('')
    expect(nostamp.time).toBe('')
  })

  /** 验证绑定模式原样输出推送的文本时刻。 */
  it('绑定文本档原样显示推送来的字符串', () => {
    const row = first({ items, timeSource: 'bound' }, [{ time: '昨日 16:00' }])

    expect(row.time).toBe('昨日 16:00')
  })

  /** 验证告警起始模式在行构建阶段留空等待迟滞补填。 */
  it('告警起始档留给迟滞去补，取值这一步先空着', () => {
    const row = first(
      { items, rowFilter: 'alarm', timeSource: 'alarmSince' },
      [{ value: 1 }],
      { [listFieldKey(0, 'value')]: OK },
    )

    expect(row.time).toBe('')
  })

  /** 验证选行阶段使用迟滞记录中的起始时刻填充时间列。 */
  it('选行时按迟滞里的起始时刻补上——那是「什么时候开始报的」，不是最后一帧', () => {
    const rows = build(
      { items, rowFilter: 'alarm', timeSource: 'alarmSince' },
      [{ value: 1 }],
    )
    const key = rows[0]?.key ?? ''
    const picked = selectRows(rows, {
      keys: [key],
      since: { [key]: AT },
      sort: 'docOrder',
      timeSource: 'alarmSince',
    })

    expect(picked[0]?.time).not.toBe('')
    expect(picked[0]?.time).toContain(':')
  })

  /** 验证缺失起始时刻记录时不伪造时间文本。 */
  it('起始时刻还没记下来时不硬造一个', () => {
    const rows = build(
      { items, rowFilter: 'alarm', timeSource: 'alarmSince' },
      [{ value: 1 }],
    )
    const picked = selectRows(rows, {
      keys: rows.map((row) => row.key),
      since: {},
      sort: 'docOrder',
      timeSource: 'alarmSince',
    })

    expect(picked[0]?.time).toBe('')
  })

  /** 验证非规则筛选模式下将告警起始时刻降级为采样时刻。 */
  it('未按规则筛选时拒绝把组件挂载时间解释为告警起始时刻', () => {
    expect(
      readListPolicy({ rowFilter: 'all', timeSource: 'alarmSince' }).timeSource,
    ).toBe('sample')
    expect(
      readListPolicy({ rowFilter: 'alarm', timeSource: 'alarmSince' })
        .timeSource,
    ).toBe('alarmSince')
    const row = first(
      { items, rowFilter: 'all', timeSource: 'alarmSince' },
      [{ value: 1 }],
      { [listFieldKey(0, 'value')]: OK },
    )
    expect(row.time).not.toBe('')
  })
})

/** 验证列表行唯一键的稳定性与防碰撞语义。 */
describe('行的键', () => {
  /** 验证配置重排后同一逻辑行保持相同的派生键。 */
  it('键由行身份派生，配置重排时同一逻辑行的键不变', () => {
    const one = build({ items: [{ label: 'A' }, { label: 'B' }] }, [])
    const flipped = build({ items: [{ label: 'B' }, { label: 'A' }] }, [])

    expect(one[1]?.key).toBe(flipped[0]?.key)
  })

  /** 验证相同配置的多行仍生成互异键名。 */
  it('两行完全同配置时仍得到不同的键', () => {
    const rows = build({ items: [{ label: 'A' }, { label: 'A' }] }, [])

    expect(rows[0]?.key).not.toBe(rows[1]?.key)
  })

  /** 验证空配置的多行之间键名互不冲突。 */
  it('一个字段都没填的行之间也不撞键', () => {
    const rows = build({ items: [{}, {}, {}] }, [])

    expect(new Set(rows.map((row) => row.key)).size).toBe(3)
  })
})

/** 验证行筛选与排序策略的行为。 */
describe('筛选与排序', () => {
  const config = {
    items: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
    rules: [
      { op: 'gte', value: 90, level: 'danger' },
      { op: 'gte', value: 50, level: 'normal' },
    ],
  }
  const values = [{ value: 95 }, { value: 60 }, { value: 1 }]

  /** 验证全部、命中与仅告警三档筛选结果的差异。 */
  it('三档筛选各筛各的，「命中」与「只看告警」的差就是正常也算命中', () => {
    const rows = build(config, values)
    /**
     * 按指定筛选模式返回保留行的名称列表。
     * @param filter 筛选模式
     */
    const kept = (filter: 'all' | 'hit' | 'alarm') =>
      rows.filter((row) => isRowKept(row, filter)).map((row) => row.label)

    expect(kept('all')).toEqual(['A', 'B', 'C'])
    expect(kept('hit')).toEqual(['A', 'B'])
    expect(kept('alarm')).toEqual(['A'])
  })

  /** 验证严重度排序按降序排列且同级保持配置序。 */
  it('严重度降序，同级按配置序稳定', () => {
    const rows = build(
      {
        items: [{ label: 'A' }, { label: 'B' }, { label: 'C' }],
        rules: [{ op: 'gt', value: 0, level: 'warning' }],
      },
      [{ value: 1 }, { value: 0 }, { value: 1 }],
    )
    const picked = selectRows(rows, {
      keys: rows.map((row) => row.key),
      since: {},
      sort: 'severity',
      timeSource: 'sample',
    })

    expect(picked.map((row) => row.label)).toEqual(['A', 'C', 'B'])
  })

  /** 验证数值降序排行使用可信原值并稳定排序。 */
  it('排行以可信原值排序，同值稳定，负数与零优先于缺失或陈旧错误值', () => {
    const values = [0, -1, 42, 1.04, 1.03, 1.04, '文本'].map((value) => ({
      value,
    }))
    const items = values.map((_, index) => ({
      label: String(index),
      precision: 0,
    }))
    const slots: Slots = {}
    items.forEach((_, index) => {
      slots[listFieldKey(index, 'value')] = OK
    })
    slots[listFieldKey(2, 'value')] = { state: 'error' }
    const rows = build({ items }, values, slots)
    const picked = selectRows(rows, {
      keys: rows.map((row) => row.key),
      sort: 'valueDesc',
      since: {},
      timeSource: 'sample',
    })
    expect(picked.map((row) => row.index)).toEqual([3, 5, 4, 0, 1, 2, 6])
    expect(rows.map((row) => row.index)).toEqual([0, 1, 2, 3, 4, 5, 6])
  })

  /** 验证配置序排序保持原始文档顺序。 */
  it('配置序那一档原样保留文档序', () => {
    const rows = build(config, values)
    const picked = selectRows(rows, {
      keys: rows.map((row) => row.key),
      since: {},
      sort: 'docOrder',
      timeSource: 'sample',
    })

    expect(picked.map((row) => row.label)).toEqual(['A', 'B', 'C'])
  })

  /** 验证按给定行键集合过滤仅保留在场行。 */
  it('不在场的行键选不出来', () => {
    const rows = build(config, values)
    const picked = selectRows(rows, {
      keys: [rows[1]?.key ?? ''],
      since: {},
      sort: 'docOrder',
      timeSource: 'sample',
    })

    expect(picked.map((row) => row.label)).toEqual(['B'])
  })
})

/** 验证告警迟滞状态机与存储句柄契约。 */
describe('迟滞', () => {
  /** 验证持续命中期间保持首次告警起始时刻不变。 */
  it('持续命中期间起始时刻不变', () => {
    const first0 = reconcileHold([], ['a'], 1000, 5000)
    const again = reconcileHold(first0.entries, ['a'], 4000, 5000)

    expect(again.entries[0]?.since).toBe(1000)
    expect(again.nextWakeMs).toBeNull()
  })

  /** 验证清除后在迟滞窗口内保留条目并在到期后移除。 */
  it('清除后按迟滞时长多留一会儿，到点才真的走', () => {
    const start = reconcileHold([], ['a'], 0, 5000)
    const held = reconcileHold(start.entries, [], 1000, 5000)
    const dropped = reconcileHold(held.entries, [], 6000, 5000)

    expect(held.entries.map((entry) => entry.key)).toEqual(['a'])
    expect(held.entries[0]?.active).toBe(false)
    expect(held.nextWakeMs).toBe(5000)
    expect(dropped.entries).toEqual([])
    expect(dropped.nextWakeMs).toBeNull()
  })

  /** 验证迟滞时长从告警清除时刻开始计算。 */
  it('迟滞从清除那一刻起算，长告警清除后同样多留', () => {
    const start = reconcileHold([], ['a'], 0, 5000)
    const still = reconcileHold(start.entries, ['a'], 60000, 5000)
    const cleared = reconcileHold(still.entries, [], 60000, 5000)
    const held = reconcileHold(cleared.entries, [], 62000, 5000)
    const dropped = reconcileHold(held.entries, [], 65001, 5000)

    expect(held.entries.map((entry) => entry.key)).toEqual(['a'])
    expect(held.nextWakeMs).toBe(3000)
    expect(dropped.entries).toEqual([])
  })

  /** 验证迟滞窗口内重新命中不重置起始时刻。 */
  it('长告警在迟滞窗内重新命中，起始时刻不重置', () => {
    const start = reconcileHold([], ['a'], 0, 5000)
    const cleared = reconcileHold(start.entries, [], 60000, 5000)
    const back = reconcileHold(cleared.entries, ['a'], 62000, 5000)

    expect(back.entries[0]?.since).toBe(0)
    expect(back.entries[0]?.clearedAt).toBeNull()
  })

  /** 验证迟滞时长为 0 时清除即移除条目。 */
  it('迟滞关掉时清除即走', () => {
    const start = reconcileHold([], ['a'], 0, 0)
    const next = reconcileHold(start.entries, [], 1, 0)

    expect(next.entries).toEqual([])
  })

  /** 验证下次唤醒毫秒数取最早到期条目的剩余时长。 */
  it('下一次该醒来的是最早到期的那一条', () => {
    const seeded = [
      { key: 'a', since: 0, active: false, clearedAt: 0 },
      { key: 'b', since: 500, active: false, clearedAt: 500 },
    ]
    const result = reconcileHold(seeded, [], 600, 1000)

    expect(result.nextWakeMs).toBe(400)
  })

  /** 验证重新命中的保留行继续沿用原起始时刻并恢复激活态。 */
  it('重新命中的行接着用原来的起始时刻，抖动不重置', () => {
    const start = reconcileHold([], ['a'], 0, 5000)
    const gone = reconcileHold(start.entries, [], 1000, 5000)
    const back = reconcileHold(gone.entries, ['a'], 2000, 5000)

    expect(back.entries[0]?.since).toBe(0)
    expect(back.entries[0]?.active).toBe(true)
  })

  /** 验证迟滞存储句柄维护历史状态并在释放后重置。 */
  it('句柄自己记着上一轮，dispose 之后从头开始', () => {
    const store = createHoldStore()
    store.reconcile(['a'], 1000, 5000)

    expect(store.reconcile(['a'], 4000, 5000).entries[0]?.since).toBe(1000)

    store.dispose()

    expect(store.reconcile(['a'], 9000, 5000).entries[0]?.since).toBe(9000)
  })

  /** 验证迟滞条目列表可展开为键到起始时刻的映射。 */
  it('迟滞表摊成「行键到起始时刻」', () => {
    expect(
      sinceMap([
        { key: 'a', since: 1, active: true, clearedAt: null },
        { key: 'b', since: 2, active: false, clearedAt: 3 },
      ]),
    ).toEqual({ a: 1, b: 2 })
  })
})

/** 验证筛选、排序、时刻与迟滞策略的读取与回落。 */
describe('筛选、排序与迟滞四个旋钮', () => {
  /** 验证空配置返回默认策略组合。 */
  it('缺省是全部、配置序、采样时刻、不迟滞', () => {
    expect(readListPolicy({})).toEqual({
      filter: 'all',
      sort: 'docOrder',
      timeSource: 'sample',
      holdMs: 0,
    })
  })

  /** 验证迟滞秒数夹到 0 至 300 后转换为毫秒。 */
  it('迟滞秒数夹到 0 到 300 再换成毫秒', () => {
    expect(readListPolicy({ holdSeconds: 30 }).holdMs).toBe(30_000)
    expect(readListPolicy({ holdSeconds: -5 }).holdMs).toBe(0)
    expect(readListPolicy({ holdSeconds: 9_999 }).holdMs).toBe(300_000)
  })

  /** 验证非法策略枚举值均回落为默认值。 */
  it('认不出的档一律回落', () => {
    const policy = readListPolicy({
      rowFilter: 'nope',
      rowSort: 'random',
      timeSource: 'wall',
    })

    expect(policy).toEqual({
      filter: 'all',
      sort: 'docOrder',
      timeSource: 'sample',
      holdMs: 0,
    })
  })
})

/** 验证列表空态文案的三种场景判断。 */
describe('空态三档', () => {
  const config = { items: [{}], noRowsText: '暂无点位', calmText: '一切正常' }

  /** 验证存在展示行时不输出空态文案。 */
  it('还有行要画时一句话都不说', () => {
    const rows = build(config, [{ value: 1 }])

    expect(readEmptyNote({ config, rows, shown: 1 })).toBe('')
  })

  /** 验证未配置行时返回空配置提示文案。 */
  it('一项都没配时说的是空态文案', () => {
    expect(readEmptyNote({ config, rows: [], shown: 0 })).toBe('暂无点位')
    expect(readEmptyNote({ config: {}, rows: [], shown: 0 })).toBe('暂无数据')
  })

  /** 验证全行无读数时报告缺失数量而非平静文案。 */
  it('绑了却一个读数都没回来时报数，不伪装成「无告警」', () => {
    const rows = build(config, [], {})

    expect(readEmptyNote({ config, rows, shown: 0 })).toBe('1 个点位无数据')
    expect(countMissing(rows)).toBe(1)
  })

  /** 验证所有行有值且均被筛选过滤时展示平静文案。 */
  it('全部有值又全部平静时才说平静', () => {
    const rows = build(config, [{ value: 1 }], allOk(0, ['value']))

    expect(readEmptyNote({ config, rows, shown: 0 })).toBe('一切正常')
    expect(countMissing(rows)).toBe(0)
  })
})

/** 验证绑点面板所需的行数与行标签派生函数。 */
describe('绑点面板那两份派生', () => {
  /** 验证行标签键名使用每行首个子槽 fieldKey。 */
  it('每一行的键是这一行第一个子槽的 fieldKey', () => {
    const items = readListItems([{ label: '出水', emitValue: 'T1' }, {}])

    expect(listRowLabels(items)).toEqual({
      'listValues[0].value': { title: '出水', id: 'T1' },
      'listValues[1].value': { title: '点位 2', id: '' },
    })
  })

  /** 验证派生行数与配置列表长度保持一致。 */
  it('数组槽应有几行跟着行列表走', () => {
    expect(listRowCounts(readListItems([{}, {}]))).toEqual({ listValues: 2 })
    expect(listRowCounts([])).toEqual({ listValues: 0 })
  })

  /** 验证子槽键名按索引与字段名拼接。 */
  it('子槽的 fieldKey 按下标与子槽名拼', () => {
    expect(listFieldKey(2, 'aux2')).toBe('listValues[2].aux2')
  })
})

/** 验证读数原因、布尔假值与进度占比计算的边界情况。 */
describe('取值原语的边角', () => {
  /** 验证正常状态返回空原因而错误状态返回默认错误说明。 */
  it('有值那一档问「为什么没有值」时一个字都不说', () => {
    expect(reasonOf('ok', undefined)).toBe('')
    expect(reasonOf('error', undefined)).toBe('读取失败')
  })

  /** 验证布尔值 false 格式化为字符串 false。 */
  it('布尔的假值照实显示，不落成占位符', () => {
    expect(first({ items: [{}] }, [{ value: false }]).value.text).toBe('false')
  })

  /** 验证全表占比分母为零时返回 0。 */
  it('全表占比的分母被喂成 0 时给 0% 而不是无穷大', () => {
    expect(
      meterPercent('share', {
        value: 5,
        aux: null,
        aux2: null,
        aux3: null,
        min: null,
        max: null,
        shareBasis: 0,
        anyValue: true,
      }),
    ).toBe(0)
  })

  /** 验证未知进度条来源返回 null。 */
  it('认不出的选源一律算不出，不拿主读数顶替', () => {
    expect(
      meterPercent('none', {
        value: 5,
        aux: 1,
        aux2: null,
        aux3: null,
        min: 0,
        max: 10,
        shareBasis: 5,
        anyValue: true,
      }),
    ).toBeNull()
  })
})
