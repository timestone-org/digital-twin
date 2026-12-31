/**
 * @fileoverview 验证 info-list 清单声明的字段预算、默认值、条件显示、跨字段校验、绑定槽与预览数据契约。
 */
import type { BindingSpec, ConfigField } from '@dt/contracts'
import { describe, expect, it } from 'vitest'

import manifest from '../../../src/modules/info-list/manifest'
import { LIST_HOVERS } from '../../../src/modules/info-list/options'
import {
  LIST_ITEMS_KEY,
  LIST_SLOT_KEY,
} from '../../../src/modules/info-list/rows'

const SCHEMA = manifest.configSchema // 清单配置字段列表
const TOP_KEYS = new Set(SCHEMA.map((field) => field.key)) // 顶层字段键集合

/**
 * 按键名查找顶层配置字段定义。
 * @param key 顶层字段键名
 */
function field(key: string): ConfigField | undefined {
  return SCHEMA.find((item) => item.key === key)
}

/** 获取列表项子字段定义列表。 */
function itemFields(): readonly ConfigField[] {
  return field(LIST_ITEMS_KEY)?.itemSchema ?? []
}

/**
 * 在指定父字段下查找子字段定义。
 * @param parent 父字段键名
 * @param key 子字段键名
 */
function subField(parent: string, key: string): ConfigField | undefined {
  const owner = field(parent)
  return [...(owner?.fields ?? []), ...(owner?.itemSchema ?? [])].find(
    (item) => item.key === key,
  )
}

/** 获取所有对象类型的顶层字段。 */
function objectFields(): readonly ConfigField[] {
  return SCHEMA.filter((item) => item.type === 'object')
}

/**
 * 提取默认值对象的所有键名。
 * @param value 默认值对象
 */
function defaultKeys(value: unknown): string[] {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? Object.keys(value)
    : []
}

/**
 * 递归收集包含子容器的字段所在嵌套深度。
 * @param fields 待扫描的配置字段列表
 * @param depth 当前嵌套层级
 */
function containerDepths(fields: readonly ConfigField[], depth = 0): number[] {
  return fields.flatMap((item) => {
    const children = item.fields ?? item.itemSchema
    if (children === undefined) return []
    return [depth, ...containerDepths(children, depth + 1)]
  })
}

/** 获取清单声明的首个数据绑定槽。 */
function slot(): BindingSpec | undefined {
  return manifest.bindings[0]
}

/** 验证清单基础身份、内容键、尺寸与状态自治声明。 */
describe('信息列表清单的身份', () => {
  /** 验证模块类型、展示名、分类、图标与卡片外壳配置。 */
  it('是数据类的多点位展示模块，吃平台那套统一卡片外观', () => {
    expect(manifest.type).toBe('info-list')
    expect(manifest.displayName).toBe('信息列表')
    expect(manifest.category).toBe('数据')
    expect(manifest.icon).toBe('table')
    expect(manifest.chrome).toBeUndefined()
    expect(manifest.chromeConfigurable).toBeUndefined()
    expect(manifest.unsupportedChromeKeys).toBeUndefined()
  })

  /** 验证清单声明的内容键列表。 */
  it('告警判据、筛选、排序、迟滞与时刻策略都属于内容', () => {
    expect(manifest.contentKeys).toEqual([
      'title',
      LIST_ITEMS_KEY,
      'noRowsText',
      'columnHeader',
      'defaultGroup',
      'subSource',
      'subLabel',
      'badge',
      'meter',
      'extras',
      'rules',
      'alarmOn',
      'rowFilter',
      'rowSort',
      'holdSeconds',
      'calmText',
      'timeSource',
    ])
  })

  /** 验证默认尺寸与最小尺寸配置。 */
  it('默认尺寸摆得下一屏行，最小尺寸仍留得住一行', () => {
    expect(manifest.defaultSize).toEqual({
      width: 360,
      height: 420,
      minWidth: 160,
      minHeight: 96,
    })
  })

  /** 验证状态自治展示与行点击联动能力声明。 */
  it('逐行自己交代取数状态，并按行上抛联动值', () => {
    expect(manifest.ownsStatusDisplay).toBe(true)
    expect(manifest.emitsInteractions).toBe(true)
    expect(manifest.hostClickable).toBe(true)
    expect(manifest.interactionEvents).toBeUndefined()
  })
})

/** 验证顶层与行内字段数量、唯一性及嵌套深度约束。 */
describe('信息列表的字段预算', () => {
  /** 验证顶层包含 35 个唯一键名字段。 */
  it('顶层三十五个字段，键唯一', () => {
    expect(SCHEMA).toHaveLength(35)
    expect(TOP_KEYS.size).toBe(35)
  })

  /** 验证行内包含十个唯一键名字段。 */
  it('行内十个字段，键唯一', () => {
    const keys = itemFields().map((item) => item.key)

    expect(keys).toEqual([
      'label',
      'unit',
      'precision',
      'tag',
      'group',
      'color',
      'icon',
      'range',
      'desc',
      'emitValue',
    ])
    expect(new Set(keys).size).toBe(keys.length)
  })

  /** 验证字段定义中不存在第三层容器嵌套。 */
  it('没有第三层容器字段——真降级时面板只是悄悄换成一个 JSON 文本框', () => {
    const depths = containerDepths(SCHEMA)

    expect(depths.length).toBeGreaterThan(0)
    expect(depths.filter((depth) => depth >= 3)).toEqual([])
  })

  /** 验证行首图标字段定义不含非法扩展键。 */
  it('图标字段只写 type，不写契约里没有的 assetKind', () => {
    expect(subField(LIST_ITEMS_KEY, 'icon')).toEqual({
      key: 'icon',
      label: '行首图标',
      group: '标记与联动',
      type: 'image',
      default: '',
      help: expect.any(String) as string,
    })
  })
})

/** 验证清单字段默认值完整性与枚举一致性。 */
describe('信息列表的缺省', () => {
  /** 验证所有顶层字段均声明默认值。 */
  it('每个顶层字段都有缺省，摊得出一份完整配置', () => {
    const missing = SCHEMA.filter((item) => item.default === undefined).map(
      (item) => item.key,
    )

    expect(missing).toEqual([])
  })

  /** 验证行内仅量程字段不设整块默认值。 */
  it('行内除量程外都有缺省', () => {
    const missing = itemFields()
      .filter((item) => item.default === undefined)
      .map((item) => item.key)

    expect(missing).toEqual(['range'])
  })

  /** 验证量程三个子键不提供默认值。 */
  it('量程的三个子键刻意没有缺省——留空是「不判」，给 0 就与真实 0 分不开', () => {
    const range = subField(LIST_ITEMS_KEY, 'range')
    const bounds = (range?.fields ?? []).map((item) => ({
      key: item.key,
      hasDefault: item.default !== undefined,
    }))

    expect(bounds).toEqual([
      { key: 'min', hasDefault: false },
      { key: 'max', hasDefault: false },
      { key: 'target', hasDefault: false },
    ])
  })

  /** 验证对象字段默认值键集合与子字段定义顺序一致。 */
  it('每个簇都有整块缺省，键集合与子字段逐字相同（含顺序）', () => {
    const drift = objectFields()
      .map((item) => ({
        key: item.key,
        onField: defaultKeys(item.default),
        onFields: (item.fields ?? []).map((child) => child.key),
      }))
      .filter((row) => row.onField.join() !== row.onFields.join())

    expect(objectFields().map((item) => item.key)).toEqual([
      'rowShape',
      'columnHeader',
      'spacing',
      'badge',
      'meter',
    ])
    expect(drift).toEqual([])
  })

  /** 验证进度条配置对象包含完整的十一个子键顺序。 */
  it('进度条那一簇十一个子键，两条条共享样式、只有选源与前缀各一套', () => {
    expect(defaultKeys(field('meter')?.default)).toEqual([
      'kind',
      'source',
      'label',
      'height',
      'width',
      'color',
      'glow',
      'dot',
      'showPercent',
      'source2',
      'label2',
    ])
  })

  /** 验证枚举字段默认值均在自身选项列表中。 */
  it('每个枚举字段的缺省都落在自己的选项里', () => {
    const stray = [...SCHEMA, ...objectFields().flatMap((f) => f.fields ?? [])]
      .filter((item) => item.type === 'enum')
      .filter(
        (item) =>
          !(item.options ?? []).some((option) => option.value === item.default),
      )
      .map((item) => item.key)

    expect(stray).toEqual([])
  })

  /** 验证枚举字段均包含非空且无重复的选项值。 */
  it('每个枚举字段都真给了选项，且取值不重复', () => {
    const broken = SCHEMA.filter((item) => item.type === 'enum')
      .map((item) => (item.options ?? []).map((option) => option.value))
      .filter(
        (values) =>
          values.length === 0 || new Set(values).size !== values.length,
      )

    expect(broken).toEqual([])
  })
})

/** 验证字段条件显示规则与文案说明。 */
describe('信息列表的条件显示', () => {
  /** 验证历史档值 lift 的界面展示标签准确。 */
  it('历史档值 lift 的界面名称描述实际辉光反馈，不宣称存在位移', () => {
    expect(LIST_HOVERS.find((item) => item.value === 'lift')?.label).toBe(
      '辉光高亮',
    )
  })

  /** 验证表头字段仅在三列布局下可见。 */
  it('表头只在三列表那一档露出来', () => {
    expect(field('columnHeader')).toMatchObject({
      when: { key: 'rowLayout', in: ['columns'] },
    })
  })

  /** 验证各布局与功能子项的条件显示规则。 */
  it('行结构、分组、徽章、进度与筛选细项只在生效时显示', () => {
    expect(field('rowLines')).toMatchObject({
      when: { key: 'rowLayout', in: ['stack'] },
    })
    expect(field('rowShape')).toMatchObject({
      when: { key: 'rowLayout', in: ['stack'] },
    })
    expect(field('defaultGroup')).toMatchObject({
      when: { key: 'grouping', in: ['tabs'] },
    })
    expect(subField('columnHeader', 'name')).toMatchObject({
      when: { key: 'show', in: [true] },
    })
    expect(subField('badge', 'style')).toMatchObject({
      when: { key: 'kind', in: ['severity', 'rule'] },
    })
    expect(subField('meter', 'source')).toMatchObject({
      when: { key: 'kind', in: ['bar'] },
    })
    expect(subField('meter', 'label2')).toMatchObject({
      when: {
        key: 'source2',
        in: ['range', 'share', 'aux', 'aux2', 'aux3'],
      },
    })
    for (const key of ['holdSeconds', 'calmText']) {
      expect(field(key)).toMatchObject({
        when: { key: 'rowFilter', in: ['hit', 'alarm'] },
      })
    }
    expect(field('timeSource')?.when).toBeUndefined()
  })

  /** 验证顶层条件显示引用的同级键真实存在。 */
  it('每条条件显示都指着一个真存在的同级字段', () => {
    const dangling = SCHEMA.filter((item) => item.when !== undefined)
      .filter((item) => !TOP_KEYS.has(item.when?.key ?? ''))
      .map((item) => item.key)

    expect(dangling).toEqual([])
  })

  /** 验证行内条件显示引用在其声明作用域内有效。 */
  it('行内条件按声明的作用域读取，分组名只在分段和页签模式提供', () => {
    const keys = new Set(itemFields().map((item) => item.key))
    for (const item of itemFields()) {
      if (item.when) {
        const available = item.when.scope === 'root' ? TOP_KEYS : keys
        expect(available.has(item.when.key)).toBe(true)
      }
    }
    expect(itemFields().find((item) => item.key === 'group')?.when).toEqual({
      scope: 'root',
      key: 'grouping',
      in: ['section', 'tabs'],
    })
  })
})

/** 验证清单跨字段配置校验规则。 */
describe('信息列表的跨字段校验', () => {
  /** 验证规则判副读数时禁止选择文本来源。 */
  it('规则判副读数时拒绝文本来源，避免规则永久无法命中', () => {
    expect(
      manifest.validateConfig?.({ alarmOn: 'sub', subSource: 'text' }),
    ).toEqual(['规则判定不能使用文本型副读数，请选择数值副读数或主读数'])
    expect(
      manifest.validateConfig?.({ alarmOn: 'sub', subSource: 'aux' }),
    ).toEqual([])
    expect(
      manifest.validateConfig?.({ alarmOn: 'value', subSource: 'text' }),
    ).toEqual([])
  })

  /** 验证副读数目标值来源帮助文案提示配置要求。 */
  it('行内目标值来源明确提示每行必须配置目标值', () => {
    expect(field('subSource')?.help).toContain('每行')
    expect(field('subSource')?.help).toContain('目标值')
  })

  /** 验证告警起始时刻仅允许用于命中或告警筛选模式。 */
  it('告警起始时刻只允许用于命中或告警筛选，并在字段帮助中明示', () => {
    expect(
      manifest.validateConfig?.({
        rowFilter: 'all',
        timeSource: 'alarmSince',
      }),
    ).toEqual(['告警起始时刻仅适用于“命中规则”或“只看告警”筛选'])
    expect(
      manifest.validateConfig?.({
        rowFilter: 'hit',
        timeSource: 'alarmSince',
      }),
    ).toEqual([])
    expect(
      manifest.validateConfig?.({
        rowFilter: 'alarm',
        timeSource: 'alarmSince',
      }),
    ).toEqual([])
    expect(field('timeSource')?.help).toContain('仅适用于')
    expect(field('timeSource')?.help).toContain('命中规则')
    expect(field('timeSource')?.help).toContain('只看告警')
  })
})

/** 验证列表数组绑定槽及子槽定义契约。 */
describe('信息列表的绑定槽', () => {
  /** 验证单一实体固定数组绑定槽定义。 */
  it('只有一个数组槽，行钉在配置里的行上', () => {
    expect(manifest.bindings).toHaveLength(1)
    expect(slot()?.key).toBe(LIST_SLOT_KEY)
    expect(slot()?.dataType).toBe('number')
    expect(slot()?.isArray).toBe(true)
    expect(slot()?.isEntityPinned).toBe(true)
  })

  /** 验证十一个绑定子槽的键名与顺序。 */
  it('十一个子槽逐字对上：一个主读数 + 三个副读数 + 状态 + 三段文本 + 三个扩展', () => {
    expect((slot()?.arrayFields ?? []).map((item) => item.key)).toEqual([
      'value',
      'aux',
      'aux2',
      'aux3',
      'status',
      'name',
      'text',
      'time',
      'extra1',
      'extra2',
      'extra3',
    ])
  })

  /** 验证状态子槽为数值类型且未声明 enumMap。 */
  it('状态子槽刻意是数值且不带 enumMap', () => {
    const status = (slot()?.arrayFields ?? []).find(
      (item) => item.key === 'status',
    )

    expect(status?.enumMap).toBeUndefined()
    expect(status?.dataType).toBe('number')
  })

  /** 验证绑定槽及全部子槽均非必填且非时序槽。 */
  it('一个子槽都不必绑，也一个都不是时序槽', () => {
    const specs = [...manifest.bindings, ...(slot()?.arrayFields ?? [])]

    expect(specs.filter((item) => item.isRequired !== undefined)).toEqual([])
    expect(specs.filter((item) => item.isTimeSeries !== undefined)).toEqual([])
  })
})

/** 验证清单派生的绑点行数与行标签。 */
describe('信息列表派生的绑点行', () => {
  /** 验证派生行数随配置条目数量变化且空配置返回 0。 */
  it('行数跟着配置里的行走，一行都没有时给的是 0 而不是漏掉这个键', () => {
    expect(manifest.bindingRowCounts?.({})).toEqual({ [LIST_SLOT_KEY]: 0 })
    expect(
      manifest.bindingRowCounts?.({
        [LIST_ITEMS_KEY]: [{ label: '甲' }, { label: '乙' }],
      }),
    ).toEqual({ [LIST_SLOT_KEY]: 2 })
  })

  /** 验证派生行标签使用首子槽键名并携带标题与标识。 */
  it('行名挂在这一行第一个子槽的 fieldKey 上，并带一份可核对的标识', () => {
    const labels = manifest.bindingRowLabels?.({
      [LIST_ITEMS_KEY]: [{ label: '出水温度', emitValue: 'out-temp' }],
    })

    expect(Object.keys(labels ?? {})).toEqual([`${LIST_SLOT_KEY}[0].value`])
    expect(labels?.[`${LIST_SLOT_KEY}[0].value`]).toEqual({
      title: expect.stringContaining('出水温度') as string,
      id: 'out-temp',
    })
  })
})

/** 验证画布预览配置与演示数据一致性。 */
describe('信息列表的画布预览', () => {
  /** 验证预览仅包含合法键且示例行数与读数长度相等。 */
  it('预览只提清单里有的键，且演示行数与演示读数对得上', () => {
    const config = manifest.preview?.config ?? {}
    const values = manifest.preview?.values ?? {}
    const rows = config[LIST_ITEMS_KEY]
    const readings = values[LIST_SLOT_KEY]

    expect(Object.keys(config)).toEqual([LIST_ITEMS_KEY])
    expect(Object.keys(values)).toEqual([LIST_SLOT_KEY])
    expect(Array.isArray(rows) && Array.isArray(readings)).toBe(true)
    expect((rows as unknown[]).length).toBe((readings as unknown[]).length)
  })
})
