/**
 * @fileoverview 校验多维雷达指标轴数据层：逐轴状态判定、量程有效性校验、对比组完整性规则、空态文案及绑定派生信息。
 */
import type { ModuleSlotMeta } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import {
  ariaSummaryOf,
  AXIS_ITEMS_KEY,
  AXIS_NOTES,
  axisFieldKey,
  axisRowCounts,
  axisRowLabels,
  buildAxisViews,
  buildCompareGroup,
  COMPARE_NOTES,
  drawnAxes,
  emptyStateOf,
  notedAxes,
  RADAR_EMPTY_TEXT,
  RADAR_TOO_FEW_TEXT,
  readGroupNames,
  signatureOf,
  type AxisView,
  type CompareGroup,
} from '../../../src/modules/radar-chart/axes'

/** 指标轴子槽状态枚举类型。 */
type State = 'ok' | 'pending' | 'error'

// 测试用四维指标配置
const FOUR = [
  { name: '能效', min: 0, max: 100, unit: '分' },
  { name: '达标率', min: 0, max: 100, unit: '分' },
  { name: '健康度', min: 0, max: 100, unit: '分' },
  { name: '清洁度', min: 0, max: 100, unit: '分' },
]

/**
 * 构建带指定读数与状态的指标轴视图列表。
 * @param config 雷达图配置对象
 * @param own 本组逐轴读数
 * @param opts 对比组读数及各组逐轴状态选项
 */
function viewsOf(
  config: Record<string, unknown>,
  own: readonly unknown[],
  opts: {
    compare?: readonly unknown[]
    states?: readonly State[]
    compareStates?: readonly State[]
  } = {},
): AxisView[] {
  const slots: Record<string, ModuleSlotMeta> = {}
  own.forEach((_, index) => {
    slots[axisFieldKey(index, 'value')] = {
      state: opts.states?.[index] ?? 'ok',
    }
  })
  opts.compare?.forEach((_, index) => {
    slots[axisFieldKey(index, 'compare')] = {
      state: opts.compareStates?.[index] ?? 'ok',
    }
  })
  return buildAxisViews({
    config,
    rows: own.map((value, index) => ({
      value,
      compare: opts.compare?.[index],
    })),
    slots,
  })
}

const BASE = { [AXIS_ITEMS_KEY]: FOUR } // 测试基础指标配置

/**
 * 将对比组读数提取为轴名与数值元组列表。
 * @param compare 对比组解析结果
 */
function pairs(compare: CompareGroup): [string, number][] {
  return compare.readings.map((item) => [item.axis.name, item.value])
}

/** 逐轴绑定与读数状态判定测试。 */
describe('逐轴状态', () => {
  /** 校验未绑定来源的指标轴被排除。 */
  it('本组那个子槽没配来源的整根轴不进输出，图例也不列它', () => {
    const views = buildAxisViews({
      config: BASE,
      rows: [{ value: 80 }, { value: 90 }],
      slots: { [axisFieldKey(0, 'value')]: { state: 'ok' } },
    })

    expect(views.map((view) => view.name)).toEqual(['能效'])
  })

  /** 校验正常、等待、错误与缺值四档状态各输出对应说明。 */
  it('四档各说各的原因，不合并成一句「无数据」', () => {
    const views = viewsOf(BASE, [80, 90, 70, undefined], {
      states: ['ok', 'pending', 'error', 'ok'],
    })

    expect(views.map((view) => view.note)).toEqual([
      '',
      AXIS_NOTES.pending,
      AXIS_NOTES.error,
      AXIS_NOTES.missing,
    ])
    expect(views.map((view) => view.legendName)).toEqual([
      '能效',
      `达标率（${AXIS_NOTES.pending}）`,
      `健康度（${AXIS_NOTES.error}）`,
      `清洁度（${AXIS_NOTES.missing}）`,
    ])
  })

  /** 校验不可绘指标轴读数置为空值。 */
  it('画不出来的那几根轴读数一律给 null，绝不留一个会被画成凹陷的 0', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60], {
      states: ['ok', 'pending', 'error', 'ok'],
    })

    expect(views.map((view) => view.value)).toEqual([80, null, null, 60])
  })

  /** 校验未命名轴使用占位名且重名轴追加去重后缀。 */
  it('没起名的按「第 N 轴」称呼，同名的按出现序去重', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 0, max: 1 },
        { name: '能效', min: 0, max: 1 },
        { min: 0, max: 1 },
      ],
    }
    const views = viewsOf(config, [1, 1, 1])

    expect(views.map((view) => view.name)).toEqual([
      '能效',
      '能效#1',
      '第 3 轴',
    ])
  })

  /** 校验缺失对应数据行时判定为无读数。 */
  it('注入袋里没有这一行时按无读数处理，不去读别的行', () => {
    const views = buildAxisViews({
      config: BASE,
      rows: [{ value: 80 }],
      slots: {
        [axisFieldKey(0, 'value')]: { state: 'ok' },
        [axisFieldKey(1, 'value')]: { state: 'ok' },
      },
    })

    expect(views.map((view) => view.note)).toEqual(['', AXIS_NOTES.missing])
  })

  /** 校验未提供槽位元信息时按数值是否存在判定。 */
  it('没下发逐槽结论时按「有没有值」退档，设计态因此照画', () => {
    const views = buildAxisViews({
      config: BASE,
      rows: [{ value: 80 }, {}],
      slots: undefined,
    })

    expect(views.map((view) => view.name)).toEqual(['能效'])
    expect(drawnAxes(views).length).toBe(1)
  })
})

/** 逐轴量程默认值、非法值与优先级判定测试。 */
describe('逐轴量程', () => {
  /** 校验未配置量程的空行使用默认范围。 */
  it('新增空行按清单缺省使用 0–100 量程', () => {
    const config = { [AXIS_ITEMS_KEY]: [{}] }

    expect(viewsOf(config, [50])[0]?.range).toEqual({ min: 0, max: 100 })
  })

  /** 校验上下限颠倒的指标轴被标记为量程错误并留空。 */
  it('量程填反的那根轴整根留空，而不是把读数夹成 0', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 100, max: 0 },
        { name: '达标率', min: 0, max: 100 },
      ],
    }
    const views = viewsOf(config, [50, 50])

    expect(views[0]?.note).toBe(AXIS_NOTES.badRange)
    expect(views[0]?.range).toBeNull()
    expect(views[0]?.value).toBeNull()
    expect(views[1]?.range).toEqual({ min: 0, max: 100 })
  })

  /** 校验上下限相等的指标轴判定为量程错误。 */
  it('上下限相等也不可归一：整条轴的长度没有意义', () => {
    const config = { [AXIS_ITEMS_KEY]: [{ name: '能效', min: 5, max: 5 }] }

    expect(viewsOf(config, [5])[0]?.note).toBe(AXIS_NOTES.badRange)
  })

  /** 校验显式留空或非法量程给出独立提示。 */
  it('量程显式留空或填入非法值时另说一句，跟填反了分开', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: null, max: 100 },
        { name: '达标率', min: 0, max: 'x' },
      ],
    }
    const views = viewsOf(config, [50, 50])

    expect(views.map((view) => view.note)).toEqual([
      AXIS_NOTES.noRange,
      AXIS_NOTES.noRange,
    ])
  })

  /** 校验量程错误优先于等待首帧状态提示。 */
  it('量程比状态先判：配置错自己不会好，等首帧再等一会儿就有了', () => {
    const config = { [AXIS_ITEMS_KEY]: [{ name: '能效', min: 100, max: 0 }] }
    const views = viewsOf(config, [50], { states: ['pending'] })

    expect(views[0]?.note).toBe(AXIS_NOTES.badRange)
  })

  /** 校验量程字段支持解析数字字符串。 */
  it('量程是手编字符串时也认，配置面之外的脏值不至于让整根轴消失', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [{ name: '能效', min: '0', max: '100' }],
    }

    expect(viewsOf(config, [50])[0]?.range).toEqual({ min: 0, max: 100 })
  })
})

/** 对比组整条展示与原因优先级测试。 */
describe('对比组是整条画或整条不画', () => {
  /** 校验未绑定任何对比槽位时标记为未配置。 */
  it('一根轴的对比子槽都没绑时整条不进 option', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60])

    expect(buildCompareGroup(drawnAxes(views)).isConfigured).toBe(false)
  })

  /** 校验全部有效轴具备对比读数时按顺序对齐输出。 */
  it('每根画出来的轴上都有对比读数才画，顺序与轴逐位对齐', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60], {
      compare: [70, 88, 76, 61],
    })
    const compare = buildCompareGroup(drawnAxes(views))

    expect(compare.isConfigured).toBe(true)
    expect(compare.note).toBe('')
    expect(pairs(compare)).toEqual([
      ['能效', 70],
      ['达标率', 88],
      ['健康度', 76],
      ['清洁度', 61],
    ])
  })

  /** 校验任一有效轴缺少对比读数时整组不输出。 */
  it('缺一根轴的对比读数就整条不画：多边形跳不过一个顶点', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60], {
      compare: [70, 88, undefined, 61],
      compareStates: ['ok', 'ok', 'ok', 'ok'],
    })
    const compare = buildCompareGroup(drawnAxes(views))

    expect(compare.note).toBe(COMPARE_NOTES.missing)
    expect(compare.readings).toEqual([])
  })

  /** 校验对比组异常原因按错误、等待、缺读数顺序选取。 */
  it('原因取最该先看的那一条：取不到 > 等首帧 > 缺读数', () => {
    const both = viewsOf(BASE, [80, 90, 70, 60], {
      compare: [70, 88, 76, 61],
      compareStates: ['pending', 'error', 'ok', 'ok'],
    })
    const waiting = viewsOf(BASE, [80, 90, 70, 60], {
      compare: [70, 88, 76, 61],
      compareStates: ['pending', 'ok', 'ok', 'ok'],
    })

    expect(buildCompareGroup(drawnAxes(both)).note).toBe(COMPARE_NOTES.error)
    expect(buildCompareGroup(drawnAxes(waiting)).note).toBe(
      COMPARE_NOTES.pending,
    )
  })

  /** 校验已剔除指标轴上的对比读数不影响其余轴判定。 */
  it('被剔出轮子的那根轴上的对比读数不参与判定', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 0, max: 100 },
        { name: '达标率', min: 0, max: 100 },
        { name: '健康度', min: 0, max: 100 },
        { name: '清洁度', min: 100, max: 0 },
      ],
    }
    const views = viewsOf(config, [80, 90, 70, 60], {
      compare: [70, 88, 76, undefined],
    })
    const compare = buildCompareGroup(drawnAxes(views))

    expect(compare.note).toBe('')
    expect(pairs(compare)).toEqual([
      ['能效', 70],
      ['达标率', 88],
      ['健康度', 76],
    ])
  })

  /** 校验无有效轴时对比组视为未配置。 */
  it('一根画得出来的轴都没有时对比组也无从谈起', () => {
    expect(buildCompareGroup([]).isConfigured).toBe(false)
  })
})

/** 无绑定、轴数不足及带原因空态文案判定测试。 */
describe('空态那三句', () => {
  /** 校验无绑定轴时使用自定义空态文案。 */
  it('一根轴都没绑时用用户配的那句', () => {
    expect(emptyStateOf({ emptyText: '未接点位' }, [])).toEqual({
      isEmpty: true,
      text: '未接点位',
    })
  })

  /** 校验空态文案为空白时回退至默认提示。 */
  it('空态文案被清空时回落一句现成的话，不留一条空白', () => {
    expect(emptyStateOf({ emptyText: '   ' }, []).text).toBe(RADAR_EMPTY_TEXT)
  })

  /** 校验有效轴不足三根时返回轴数不足提示。 */
  it('绑了但指标配得太少时另说一句，跟「没接」分开', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 0, max: 1 },
        { name: '达标率', min: 0, max: 1 },
      ],
    }
    const views = viewsOf(config, [1, 1])

    expect(emptyStateOf({ ...config, emptyText: '未接点位' }, views)).toEqual({
      isEmpty: true,
      text: RADAR_TOO_FEW_TEXT,
    })
  })

  /** 校验存在不可绘轴时将各轴原因附加到空态提示后。 */
  it('有轴画不出来时把原因逐根挂在后面：不然不知道该修哪一根', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 100, max: 0 },
        { name: '达标率', min: 0, max: 100 },
        { name: '健康度', min: 0, max: 100 },
      ],
    }
    const views = viewsOf(config, [1, 1, 1], {
      states: ['ok', 'error', 'ok'],
    })

    expect(emptyStateOf(config, views).text).toBe(
      `${RADAR_TOO_FEW_TEXT}：能效（${AXIS_NOTES.badRange}）；达标率（${AXIS_NOTES.error}）`,
    )
  })

  /** 校验至少三根有效轴时不进入空态并保留异常轴列表。 */
  it('画得出三根就不是空态，剩下几根接不上不算', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60], {
      states: ['ok', 'ok', 'ok', 'error'],
    })

    expect(emptyStateOf(BASE, views)).toEqual({ isEmpty: false, text: '' })
    expect(notedAxes(views).map((view) => view.name)).toEqual(['清洁度'])
  })
})

/** 本组与对比组显示名称归一化测试。 */
describe('两组的称呼', () => {
  /** 校验空白组名回退至默认称呼。 */
  it('留空回落到出厂称呼：空名字认领不到任何图例项', () => {
    expect(readGroupNames({ seriesName: '  ', compareName: '' })).toEqual({
      series: '本组',
      compare: '对比组',
    })
  })

  /** 校验非空组名原样保留。 */
  it('配了就用配的', () => {
    expect(
      readGroupNames({ seriesName: '本月', compareName: '去年同期' }),
    ).toEqual({ series: '本月', compare: '去年同期' })
  })
})

/** 渲染签名与读屏摘要生成测试。 */
describe('签名与读屏摘要', () => {
  /** 校验任一组读数变化均触发签名变更。 */
  it('本组或对比组任一个读数变了签名就变', () => {
    const before = signatureOf(viewsOf(BASE, [80, 90, 70, 60]))
    const own = signatureOf(viewsOf(BASE, [81, 90, 70, 60]))
    const other = signatureOf(
      viewsOf(BASE, [80, 90, 70, 60], { compare: [1, 2, 3, 4] }),
    )

    expect(own).not.toBe(before)
    expect(other).not.toBe(before)
  })

  /** 校验无绑定轴时读屏摘要返回空字符串。 */
  it('一根轴都没配来源时摘要给空串，壳据此把整个属性省掉', () => {
    expect(ariaSummaryOf(BASE, [])).toBe('')
  })

  /** 校验读屏摘要依次包含本组、对比组与异常轴信息。 */
  it('摘要逐轴报本组读数，再报对比组，最后报画不出来的那几根', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '能效', min: 0, max: 100, unit: '分', precision: 0 },
        { name: '达标率', min: 0, max: 100, unit: '分', precision: 0 },
        { name: '健康度', min: 0, max: 100, unit: '分', precision: 0 },
        { name: '清洁度', min: 100, max: 0 },
      ],
    }
    const views = viewsOf(config, [80, 90, 70, 60], {
      compare: [70, 88, 76, 61],
    })

    expect(ariaSummaryOf(config, views)).toBe(
      '多维雷达，本组共 3 根轴：能效 80分；达标率 90分；健康度 70分' +
        '；对比组：能效 70分；达标率 88分；健康度 76分' +
        `；另有 1 根指标轴无法显示：清洁度（${AXIS_NOTES.badRange}）`,
    )
  })

  /** 校验对比组不完整时摘要仅播报异常原因。 */
  it('对比组画不全时摘要只说原因，不编一组读数出来', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60], {
      compare: [70, 88, 76, 61],
      compareStates: ['error', 'ok', 'ok', 'ok'],
    })

    expect(ariaSummaryOf(BASE, views)).toContain(
      `对比组（${COMPARE_NOTES.error}）`,
    )
  })

  /** 校验所有轴均不可绘时摘要仍播报全部原因。 */
  it('一根轴都画不出来时摘要照样把原因报出来：图例关得掉，读屏关不掉', () => {
    const views = viewsOf(BASE, [80, 90, 70, 60], {
      states: ['error', 'error', 'error', 'error'],
    })

    expect(ariaSummaryOf(BASE, views)).toBe(
      '多维雷达，暂无可显示的指标轴；另有 4 根指标轴无法显示：' +
        `能效（${AXIS_NOTES.error}）、达标率（${AXIS_NOTES.error}）、` +
        `健康度（${AXIS_NOTES.error}）、清洁度（${AXIS_NOTES.error}）`,
    )
  })

  /** 校验逐轴单位与小数位优先于整块默认值。 */
  it('逐轴单位与小数位优先，缺了才用整块那一份', () => {
    const config = {
      [AXIS_ITEMS_KEY]: [
        { name: '温度', min: 0, max: 100, unit: '℃', precision: 1 },
        { name: '压力', min: 0, max: 100 },
        { name: '流量', min: 0, max: 100 },
      ],
      unit: 'kPa',
      precision: 0,
    }

    expect(
      ariaSummaryOf(config, viewsOf(config, [12.345, 12.345, 1])),
    ).toContain('温度 12.3℃；压力 12kPa')
  })
})

/** 绑定面板行标题与行数派生测试。 */
describe('绑点面板上的行', () => {
  /** 校验行标题与标识挂载在各行首个子槽键上。 */
  it('行标题跟着指标名走，键是这一行第一个子槽', () => {
    const config = { [AXIS_ITEMS_KEY]: [{ name: '能效' }, {}] }
    const labels = axisRowLabels(config)

    expect(labels[axisFieldKey(0, 'value')]).toEqual({
      title: '能效',
      id: '能效',
    })
    expect(labels[axisFieldKey(1, 'value')]?.title).toBe('第 2 轴')
    expect(labels[axisFieldKey(0, 'compare')]).toBeUndefined()
  })

  /** 校验绑定行数随指标数量变化且空配置返回零。 */
  it('行数跟着指标走；一根都没有时也给 0，不许把键漏掉', () => {
    expect(axisRowCounts({ [AXIS_ITEMS_KEY]: FOUR })).toEqual({
      axisValues: 4,
    })
    expect(axisRowCounts({})).toEqual({ axisValues: 0 })
  })
})
