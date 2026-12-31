/**
 * @fileoverview 验证 info-list 各配置预设的数据结构、键集合、对象子键顺序、枚举取值及颜色 token 约束。
 */
import type { ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/info-list/manifest'
import { INFO_LIST_PRESETS } from '../../../src/modules/info-list/presets'

const SCHEMA = manifest.configSchema // 清单配置字段列表
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 顶层字段键集合
const OBJECT_FIELDS = SCHEMA.filter((field) => field.type === 'object') // 对象簇字段列表

// 排除排行预设后的场景预设集合
const SCENE_PRESETS = INFO_LIST_PRESETS.filter(
  (preset) => preset.id !== 'reading-rank',
)
const CONTENT_KEYS = manifest.contentKeys ?? [] // 清单声明的内容键列表
// 场景预设允许覆盖的语义键集合
const SEMANTIC_PRESET_KEYS = [
  'columnHeader',
  'defaultGroup',
  'subSource',
  'subLabel',
  'badge',
  'meter',
  'extras',
  'alarmOn',
  'rowFilter',
  'rowSort',
  'holdSeconds',
  'calmText',
  'timeSource',
] as const

/**
 * 将未知值安全收窄为键值记录对象。
 * @param value 待转换的输入值
 */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

/**
 * 将未知值安全收窄为数组。
 * @param value 待转换的输入值
 */
function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

/**
 * 提取配置字段允许的枚举取值列表。
 * @param field 配置字段定义
 */
function optionValues(field: ConfigField): unknown[] {
  return (field.options ?? []).map((option) => option.value)
}

/**
 * 收集记录中超出字段可选范围的枚举取值路径。
 * @param fields 当前层级字段定义列表
 * @param record 待校验的配置记录
 * @param at 当前路径前缀
 */
function strayEnums(
  fields: readonly ConfigField[],
  record: Record<string, unknown>,
  at: string,
): string[] {
  const found: string[] = []
  for (const [key, value] of Object.entries(record)) {
    const field = fields.find((item) => item.key === key)
    if (field === undefined) continue
    if (field.type === 'enum' && !optionValues(field).includes(value)) {
      found.push(`${at}.${key}=${String(value)}`)
    }
    found.push(...strayNested(field, value, `${at}.${key}`))
  }
  return found
}

/**
 * 递归校验嵌套对象或数组字段中的枚举取值。
 * @param field 父级配置字段定义
 * @param value 字段当前值
 * @param at 当前路径前缀
 */
function strayNested(field: ConfigField, value: unknown, at: string): string[] {
  if (field.fields !== undefined) {
    return strayEnums(field.fields, asRecord(value), at)
  }
  const rows = field.itemSchema
  if (rows === undefined) return []
  return asArray(value).flatMap((row, index) =>
    strayEnums(rows, asRecord(row), `${at}[${index}]`),
  )
}

/**
 * 递归收集配置对象中的所有颜色字段取值及路径。
 * @param value 待扫描的配置值
 * @param at 当前路径前缀
 */
function colorsIn(value: unknown, at: string): { at: string; color: string }[] {
  if (Array.isArray(value)) {
    return value.flatMap((row, index) => colorsIn(row, `${at}[${index}]`))
  }
  const record = asRecord(value)
  return Object.entries(record).flatMap(([key, child]) =>
    typeof child === 'string' && /color$/i.test(key)
      ? [{ at: `${at}.${key}`, color: child }]
      : colorsIn(child, `${at}.${key}`),
  )
}

/** 验证预设列表的标识顺序、清单挂载引用与文案完整性。 */
describe('信息列表的八套预设', () => {
  /** 验证全部预设标识与排列顺序。 */
  it('id 集合恰是写死的这八个，顺序即面板上的排布', () => {
    expect(INFO_LIST_PRESETS.map((preset) => preset.id)).toEqual([
      'row-list',
      'three-col',
      'target-badge-list',
      'source-card',
      'terminal-card',
      'vessel-card',
      'work-order',
      'alarm-rows',
      'reading-rank',
    ])
  })

  /** 验证清单直接引用同一份预设数组。 */
  it('清单挂的就是这一份，不是另抄的一份', () => {
    expect(manifest.configPresets).toBe(INFO_LIST_PRESETS)
  })

  /** 验证每套预设均具备非空按钮文案与说明。 */
  it('每套都有按钮文案与一句话说明', () => {
    const thin = INFO_LIST_PRESETS.filter(
      (preset) => preset.label.trim() === '' || (preset.hint ?? '') === '',
    ).map((preset) => preset.id)

    expect(thin).toEqual([])
  })
})

/** 验证预设包含的键集合、对象范围及语义边界。 */
describe('预设写的键', () => {
  /** 验证预设写入键均存在于清单顶层字段。 */
  it('每个键都在清单的顶层键集合里', () => {
    const unknown = INFO_LIST_PRESETS.flatMap((preset) =>
      Object.keys(preset.config)
        .filter((key) => !TOP_KEYS.has(key))
        .map((key) => `${preset.id}.${key}`),
    )

    expect(unknown).toEqual([])
  })

  /** 验证读数排行预设保留用户内容与滚动设置。 */
  it('读数排行保留条目、规则、筛选、扩展读数与滚动设置', () => {
    const preset = INFO_LIST_PRESETS.find((item) => item.id === 'reading-rank')
    const config = preset?.config ?? {}
    expect(CONTENT_KEYS.filter((key) => key in config)).toEqual([
      'meter',
      'rowSort',
    ])
    expect(config.rowShape).toMatchObject({ lead: 'rank', extras: true })
    expect(config).not.toHaveProperty('autoScroll')
  })

  /** 验证各场景预设写入一致的基础配置键集合。 */
  it('八套写的是同一组基础配置键——少一个就会残留上一套取值', () => {
    const shapes = SCENE_PRESETS.map((preset) =>
      Object.keys(preset.config)
        .filter((key) => key !== 'rules')
        .sort()
        .join(','),
    )

    expect(new Set(shapes).size).toBe(1)
    expect(
      Object.keys(INFO_LIST_PRESETS[0]?.config ?? {}).filter(
        (key) => key !== 'rules',
      ),
    ).toHaveLength(31)
  })

  /** 验证仅容器卡与工单预设声明默认规则列表。 */
  it('只有这两套带出厂规则，其余六套一个字都不碰它', () => {
    const carriers = INFO_LIST_PRESETS.filter(
      (preset) => 'rules' in preset.config,
    ).map((preset) => preset.id)

    expect(carriers).toEqual(['vessel-card', 'work-order'])
  })

  /** 验证预设仅覆盖声明允许的告警与筛选语义键。 */
  it('只允许明确声明的告警与筛选语义进入预设', () => {
    const semantic = new Set<string>(SEMANTIC_PRESET_KEYS)
    const wiped = INFO_LIST_PRESETS.flatMap((preset) =>
      CONTENT_KEYS.filter(
        (key) => key !== 'rules' && key in preset.config && !semantic.has(key),
      ).map((key) => `${preset.id}.${key}`),
    )

    expect(wiped).toEqual([])
    expect(
      SCENE_PRESETS.flatMap((preset) =>
        SEMANTIC_PRESET_KEYS.filter((key) => !(key in preset.config)).map(
          (key) => `${preset.id}.${key}`,
        ),
      ),
    ).toEqual([])
    expect(CONTENT_KEYS.filter((key) => TOP_KEYS.has(key))).toEqual(
      CONTENT_KEYS,
    )
  })
})

/** 验证预设中枚举取值、子对象键序与颜色变量引用。 */
describe('预设写的取值', () => {
  /** 验证顶层与嵌套枚举取值均落在选项列表中。 */
  it('每个枚举取值都在该字段的选项里，簇内与行内也一样', () => {
    const stray = INFO_LIST_PRESETS.flatMap((preset) =>
      strayEnums(SCHEMA, preset.config, preset.id),
    )

    expect(stray).toEqual([])
  })

  /** 验证枚举校验器可识别非法顶层与嵌套枚举值。 */
  it('扫描器认得出真写错了档位的那一处', () => {
    expect(strayEnums(SCHEMA, { rowShell: '描边卡' }, 'demo')).toEqual([
      'demo.rowShell=描边卡',
    ])
    expect(strayEnums(SCHEMA, { badge: { kind: 'devices' } }, 'demo')).toEqual([
      'demo.badge.kind=devices',
    ])
  })

  /** 验证每个对象字段子键集合及顺序与字段缺省一致。 */
  it('每套都把每一个簇写全，子键顺序与该字段缺省逐字相同', () => {
    const drift = INFO_LIST_PRESETS.flatMap((preset) =>
      OBJECT_FIELDS.filter((field) => field.key in preset.config).map(
        (field) => ({
          at: `${preset.id}.${field.key}`,
          wrote: Object.keys(asRecord(preset.config[field.key])).join(),
          want: Object.keys(asRecord(field.default)).join(),
        }),
      ),
    ).filter((row) => row.wrote !== row.want)

    expect(OBJECT_FIELDS.length).toBeGreaterThan(0)
    expect(drift).toEqual([])
  })

  /** 验证行编排段数不超过三段且每段写全四个段位键。 */
  it('行编排每一段都写全四个段位，最多三段', () => {
    const wanted = ['left', 'left2', 'right', 'right2'].join()
    const drift = INFO_LIST_PRESETS.flatMap((preset) => {
      const lines = asArray(preset.config.rowLines)
      return [
        ...(lines.length > 3 ? [`${preset.id}.rowLines 超过三段`] : []),
        ...lines
          .map((line, index) => ({
            at: `${preset.id}.rowLines[${index}]`,
            wrote: Object.keys(asRecord(line)).join(),
          }))
          .filter((row) => row.wrote !== wanted)
          .map((row) => `${row.at}=${row.wrote}`),
      ]
    })

    expect(drift).toEqual([])
  })

  /** 验证扩展指标数量不超过三格且每格写全三个键。 */
  it('扩展指标每一格都写全三个键，最多三格', () => {
    const wanted = ['label', 'unit', 'precision'].join()
    const drift = INFO_LIST_PRESETS.flatMap((preset) => {
      const cells = asArray(preset.config.extras)
      return [
        ...(cells.length > 3 ? [`${preset.id}.extras 超过三格`] : []),
        ...cells
          .filter((cell) => Object.keys(asRecord(cell)).join() !== wanted)
          .map(
            (cell) =>
              `${preset.id}.extras:${Object.keys(asRecord(cell)).join()}`,
          ),
      ]
    })

    expect(drift).toEqual([])
  })

  /** 验证所有非空颜色值均引用主题 CSS 变量。 */
  it('颜色一律 var(--…) 引用：算出来的色值换肤时不跟着走', () => {
    const literal = INFO_LIST_PRESETS.flatMap((preset) =>
      colorsIn(preset.config, preset.id),
    ).filter((entry) => entry.color !== '' && !entry.color.startsWith('var(--'))

    expect(literal).toEqual([])
  })

  /** 验证颜色扫描器覆盖规则表及嵌套颜色字段。 */
  it('扫描器真的走到了规则表里那一层颜色', () => {
    const found = INFO_LIST_PRESETS.flatMap((preset) =>
      colorsIn(preset.config, preset.id),
    ).map((entry) => entry.at)

    expect(found).toContain('vessel-card.rules[0].color')
    expect(found).toContain('work-order.rules[2].color')
    expect(found).toContain('row-list.valueColor')
    expect(found).toContain('row-list.meter.color')
  })
})

/** 验证带默认规则预设的阈值顺序、文案与严重度配置。 */
describe('两套按值分color的预设', () => {
  /** 验证容器卡水温规则按高危优先顺序排列并引用对应状态色。 */
  it('水温梯度四档高危在前——顺序反了会让「两档都超」判成偏热', () => {
    const rules = asArray(
      INFO_LIST_PRESETS.find((preset) => preset.id === 'vessel-card')?.config
        .rules,
    ).map((rule) => asRecord(rule))

    expect(rules.map((rule) => [rule.op, rule.value, rule.value2])).toEqual([
      ['gt', 55, undefined],
      ['gt', 45, undefined],
      ['lt', 30, undefined],
      ['between', 30, 45],
    ])
    expect(rules.map((rule) => rule.level)).toEqual([
      'danger',
      'warning',
      'info',
      'normal',
    ])
    expect(rules.map((rule) => rule.color)).toEqual([
      'var(--state-danger)',
      'var(--state-warning)',
      'var(--state-info)',
      'var(--accent-secondary)',
    ])
  })

  /** 验证工单预设三档规则使用正常级别并提供状态徽章文案。 */
  it('工单三档状态的严重度全填正常，只借规则表拿文案与颜色', () => {
    const preset = INFO_LIST_PRESETS.find(
      (item) => item.id === 'work-order',
    )?.config
    const rules = asArray(preset?.rules).map((rule) => asRecord(rule))

    expect(rules.map((rule) => [rule.op, rule.value, rule.label])).toEqual([
      ['eq', 0, '待执行'],
      ['eq', 1, '执行中'],
      ['eq', 2, '已完成'],
    ])
    expect(rules.map((rule) => rule.level)).toEqual([
      'normal',
      'normal',
      'normal',
    ])
    expect(preset?.alarmOn).toBe('sub')
    expect(preset?.badge).toEqual({ kind: 'rule', style: 'solid' })
  })
})

/** 验证各预设的行外壳、分组、布局与特色能力配置。 */
describe('八套预设各自的身份取值', () => {
  /** 验证各预设的行外壳、分组、滚动速度与时刻来源。 */
  it('每套的行外壳、分组、滚动秒数与时刻来源都是它自己那一套', () => {
    const shapes = SCENE_PRESETS.map((preset) => [
      preset.id,
      preset.config.rowShell,
      preset.config.grouping,
      preset.config.scrollSpeed,
      preset.config.timeSource,
    ])

    expect(shapes).toEqual([
      ['row-list', 'divider', 'none', 3, 'sample'],
      ['three-col', 'divider', 'none', 3, 'sample'],
      ['target-badge-list', 'divider', 'none', 3, 'sample'],
      ['source-card', 'accent', 'none', 5, 'sample'],
      ['terminal-card', 'card', 'tabs', 4, 'sample'],
      ['vessel-card', 'card', 'section', 4, 'sample'],
      ['work-order', 'edge', 'none', 3, 'bound'],
      ['alarm-rows', 'edge', 'none', 3, 'alarmSince'],
    ])
  })

  /** 验证仅活动告警预设启用告警筛选与严重度排序。 */
  it('只有活动告警那一套筛掉不告警的行并按严重度排序', () => {
    const filters = SCENE_PRESETS.map((preset) => [
      preset.config.rowFilter,
      preset.config.rowSort,
    ])

    expect(filters.filter((row) => row[0] !== 'all')).toEqual([
      ['alarm', 'severity'],
    ])
  })

  /** 验证仅三列表预设采用三列布局并显示独立单位列和表头。 */
  it('三列表是唯一走三列排版并摆出表头的那一套', () => {
    const columns = INFO_LIST_PRESETS.filter(
      (preset) => preset.config.rowLayout === 'columns',
    )

    expect(columns.map((preset) => preset.id)).toEqual(['three-col'])
    expect(columns[0]?.config.columnHeader).toEqual({
      show: true,
      name: '名称',
      value: '数值',
      unit: '单位',
    })
    expect(columns[0]?.config.unitPlace).toBe('column')
  })

  /** 验证仅容器卡预设同时配置两条进度条数据源。 */
  it('两条同构进度条只有容器卡片那一套用得上', () => {
    const twoBars = INFO_LIST_PRESETS.filter(
      (preset) => asRecord(preset.config.meter).source2 !== 'none',
    )

    expect(twoBars.map((preset) => preset.id)).toEqual(['vessel-card'])
    expect(twoBars[0]?.config.meter).toMatchObject({
      source: 'range',
      label: '占比',
      dot: true,
      source2: 'aux2',
      label2: '液位',
    })
  })

  /** 验证仅能源源卡片预设配置三格扩展指标行。 */
  it('扩展指标行只有能源源卡片那一套摆得出来，三格逐字对上参考观感', () => {
    const withExtras = INFO_LIST_PRESETS.filter(
      (preset) => asArray(preset.config.extras).length > 0,
    )

    expect(withExtras.map((preset) => preset.id)).toEqual(['source-card'])
    expect(withExtras[0]?.config.extras).toEqual([
      { label: '功率', unit: 'kW', precision: 1 },
      { label: '温度', unit: '℃', precision: 1 },
      { label: '流量', unit: 'm³/h', precision: 1 },
    ])
    expect(asRecord(withExtras[0]?.config.rowShape).extras).toBe(true)
  })
})
