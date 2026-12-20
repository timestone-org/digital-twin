/** @fileoverview 校验属性表单的条件显示、分组构建、预设命中、覆盖提示与依赖链传递。 */
import { describe, expect, it } from 'vitest'
import type { ConfigField, ConfigPreset } from '@dt/contracts'

import {
  activePresetIds,
  formGroups,
  isFieldVisible,
  presetHelp,
} from '@/features/dashboard/configForm'

// 显示标题条开关字段
const SHOW: ConfigField = {
  key: 'showTitle',
  label: '显示标题条',
  type: 'boolean',
  group: '标题',
}

// 依赖标题开关的标题字段
const TITLE: ConfigField = {
  key: 'title',
  label: '标题',
  type: 'string',
  group: '标题',
  when: { key: 'showTitle', in: [true] },
}

// 强调色字段
const ACCENT: ConfigField = {
  key: 'accent',
  label: '强调色',
  type: 'color',
  group: '外观',
}

const LOOSE: ConfigField = { key: 'note', label: '备注', type: 'string' } // 未分组备注字段

// 风格枚举字段
const VARIANT: ConfigField = {
  key: 'variant',
  label: '风格',
  type: 'enum',
  group: '外观',
}

// 横向扫光开关字段
const SCAN: ConfigField = {
  key: 'scan',
  label: '横向扫光',
  type: 'boolean',
  group: '动效',
  when: { key: 'variant', in: ['tech'] },
}

// 扫光宽度数值字段
const SCAN_WIDTH: ConfigField = {
  key: 'scanWidth',
  label: '扫光宽度',
  type: 'number',
  group: '动效',
  when: { key: 'scan', in: [true] },
}

const CHAIN: readonly ConfigField[] = [VARIANT, SCAN, SCAN_WIDTH] // 三级条件依赖字段链

/** 字段条件显示测试。 */
describe('条件显示', () => {
  /** 验证嵌套字段按根作用域条件与上游开关共同判定可见性。 */
  it('嵌套字段按模块根条件和上游开关判断，批量取共同可用项', () => {
    const width: ConfigField = {
      key: 'width',
      label: '罐宽',
      type: 'number',
      when: { scope: 'root', key: 'shape', in: ['tank'] },
    }
    const shape: ConfigField = {
      key: 'shape',
      label: '形状',
      type: 'enum',
      when: { key: 'enabled', in: [true] },
    }
    const tank = { shape: 'tank', enabled: true }
    /**
     * 计算给定配置集合下宽度字段的可见分组结果。
     * @param configs 待校验的配置对象列表
     */
    const groups = (configs: Record<string, unknown>[]) =>
      formGroups([width], { shape: 'arc' }, { schema: [shape], configs })
    expect(groups([tank])[0]?.fields).toEqual([width])
    expect(groups([tank, { ...tank, shape: 'arc' }])).toEqual([])
    expect(groups([{ ...tank, enabled: false }])).toEqual([])
  })
  /** 验证无条件声明的字段始终可见。 */
  it('没有 when 的字段永远显示', () => {
    expect(isFieldVisible(ACCENT, {})).toBe(true)
  })

  /** 验证依赖键取值落在允许集合内时字段显示。 */
  it('依赖键落在 in 里才显示', () => {
    expect(isFieldVisible(TITLE, { showTitle: true })).toBe(true)
    expect(isFieldVisible(TITLE, { showTitle: false })).toBe(false)
  })

  /** 验证依赖键缺失时条件字段不显示。 */
  it('依赖键没配过时按缺席算，不显示', () => {
    expect(isFieldVisible(TITLE, {})).toBe(false)
  })
})

/** 表单分段组织测试。 */
describe('分段', () => {
  /** 验证字段按声明分组并保持首次出现的段序。 */
  it('按 group 分段，段序即字段首次出现的顺序', () => {
    const groups = formGroups([ACCENT, SHOW, TITLE], { showTitle: true })

    expect(groups.map((group) => group.title)).toEqual(['外观', '标题'])
    expect(groups[1]?.fields.map((field) => field.key)).toEqual([
      'showTitle',
      'title',
    ])
  })

  /** 验证未指定分组的字段归入基础分段。 */
  it('没声明 group 的字段落在「基础」段', () => {
    expect(formGroups([LOOSE], {}).map((group) => group.title)).toEqual([
      '基础',
    ])
  })

  /** 验证全部字段不可见时不输出空分段。 */
  it('条件不满足的字段不进任何段，整段空了就不出现', () => {
    const groups = formGroups([TITLE], { showTitle: false })

    expect(groups).toEqual([])
  })
})

/** 预设命中与提示测试。 */
describe('预设命中', () => {
  /**
   * 构造测试用配置预设。
   * @param id 预设标识
   * @param config 预设配置键值表
   */
  function preset(id: string, config: Record<string, unknown>): ConfigPreset {
    return { id, label: id, config }
  }

  /** 验证预设声明的全部键与当前配置相等时命中。 */
  it('预设写过的键全部与当前值相等才命中', () => {
    const presets = [preset('a', { size: 12, color: 'red' })]

    expect(activePresetIds(presets, { size: 12, color: 'red' })).toEqual(
      new Set(['a']),
    )
    expect(activePresetIds(presets, { size: 12, color: 'blue' })).toEqual(
      new Set(),
    )
  })

  /** 验证预设外的额外配置键不影响命中判断。 */
  it('子集语义：预设之外的键不参与判定', () => {
    const presets = [preset('a', { size: 12 })]

    expect(activePresetIds(presets, { size: 12, other: '随便什么' })).toEqual(
      new Set(['a']),
    )
  })

  /** 验证多个满足条件的预设可同时命中。 */
  it('多个预设可以同时命中', () => {
    const presets = [preset('a', { size: 12 }), preset('b', { color: 'red' })]

    expect(activePresetIds(presets, { size: 12, color: 'red' })).toEqual(
      new Set(['a', 'b']),
    )
  })

  /** 验证预设值与当前配置相等时不论来源均判定命中。 */
  it('预设值与铺过缺省的取值相等即命中，不区分「配的」还是「缺省的」', () => {
    const presets = [preset('a', { showBar: true })]

    expect(activePresetIds(presets, { showBar: true })).toEqual(new Set(['a']))
  })

  /** 验证对象与数组按内容深比较判定命中。 */
  it('对象与数组按深比较，不按引用', () => {
    const presets = [preset('a', { pad: [8, 12, 6], font: { size: 14 } })]

    expect(
      activePresetIds(presets, { pad: [8, 12, 6], font: { size: 14 } }),
    ).toEqual(new Set(['a']))
    expect(
      activePresetIds(presets, { pad: [8, 12, 7], font: { size: 14 } }),
    ).toEqual(new Set())
  })

  /** 验证预设键在当前配置中缺失时不命中。 */
  it('预设键在 resolved 里缺席时不命中——undefined 不等于任何写过的值', () => {
    const presets = [preset('a', { size: 12 })]

    expect(activePresetIds(presets, {})).toEqual(new Set())
  })

  /** 验证空预设列表返回空命中集合。 */
  it('没有预设就给空集', () => {
    expect(activePresetIds([], { size: 12 })).toEqual(new Set())
  })

  /** 验证会覆盖内容键的预设在提示文案中附加告警说明。 */
  it('覆盖内容键的场景预设在按需提示中明确告警', () => {
    const template = {
      id: 'alarm',
      label: '活动告警',
      hint: '按严重度排序。',
      config: { rowFilter: 'alarm', hover: 'tint' },
    }

    expect(presetHelp(template, ['rowFilter'])).toBe(
      '按严重度排序。 该预设会覆盖当前内容或数据规则。',
    )
    expect(presetHelp(template, [])).toBe('按严重度排序。')
  })
})

/** 条件依赖链传递测试。 */
describe('条件沿 when 链传递', () => {
  /** 验证依赖链各环节均满足时下游字段显示。 */
  it('链上每一环都满足时显示', () => {
    const config = { variant: 'tech', scan: true }

    expect(isFieldVisible(SCAN_WIDTH, config, CHAIN)).toBe(true)
  })

  /** 验证上游条件不满足时下游字段不显示。 */
  it('上游那一环不满足时，下游也不显示', () => {
    const config = { variant: 'plain', scan: true }

    expect(isFieldVisible(SCAN_WIDTH, config, CHAIN)).toBe(false)
  })

  /** 验证分组结果同样隐藏上游未满足的下游字段。 */
  it('formGroups 里也不会漏出下游字段', () => {
    const groups = formGroups(CHAIN, { variant: 'plain', scan: true })
    const keys = groups.flatMap((group) => group.fields.map((one) => one.key))

    expect(keys).toEqual(['variant'])
  })

  /** 验证循环依赖条件不会造成死循环并能正确求值。 */
  it('声明成环时不死循环', () => {
    const left: ConfigField = {
      key: 'a',
      label: 'A',
      type: 'boolean',
      when: { key: 'b', in: [true] },
    }
    const right: ConfigField = {
      key: 'b',
      label: 'B',
      type: 'boolean',
      when: { key: 'a', in: [true] },
    }

    expect(isFieldVisible(left, { a: true, b: true }, [left, right])).toBe(true)
    expect(isFieldVisible(left, { a: true, b: false }, [left, right])).toBe(
      false,
    )
  })

  /** 验证未提供同级字段列表时仅判断当前字段自身条件。 */
  it('不给同级清单时只判自己那一环', () => {
    expect(isFieldVisible(SCAN_WIDTH, { variant: 'plain', scan: true })).toBe(
      true,
    )
  })
})
