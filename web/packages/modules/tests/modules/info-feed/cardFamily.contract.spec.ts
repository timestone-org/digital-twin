/**
 * @fileoverview 验证卡片族四个模块的身份唯一性及与预设清单的完整覆盖契约。
 */
import { isIconName } from '@dt/ui'
import { describe, expect, it } from 'vitest'

import gaugeCard from '../../../src/modules/gauge-card/manifest'
import infoCard from '../../../src/modules/info-card/manifest'
import infoFeed from '../../../src/modules/info-feed/manifest'
import infoList from '../../../src/modules/info-list/manifest'

const FAMILY = [infoCard, infoList, infoFeed, gaugeCard] // 卡片族四个模块清单

// 待核对的参考模块与新模块预设映射表
const COVERAGE: { source: string; type: string; presets: string[] }[] = [
  { source: 'kpi-card', type: 'info-card', presets: ['kpi-single'] },
  { source: 'kpi-group', type: 'info-card', presets: ['kpi-grid'] },
  {
    source: 'icon-kpi-group',
    type: 'info-card',
    presets: ['icon-grid', 'icon-column'],
  },
  { source: 'list', type: 'info-list', presets: ['row-list'] },
  { source: 'tag-table', type: 'info-list', presets: ['three-col'] },
  {
    source: 'metric-status-table',
    type: 'info-list',
    presets: ['target-badge-list'],
  },
  { source: 'source-list', type: 'info-list', presets: ['source-card'] },
  { source: 'terminal-list-v2', type: 'info-list', presets: ['terminal-card'] },
  { source: 'vessel-list', type: 'info-list', presets: ['vessel-card'] },
  { source: 'work-order-list', type: 'info-list', presets: ['work-order'] },
  { source: 'alarm-list', type: 'info-list', presets: ['alarm-rows'] },
  {
    source: 'feed-list',
    type: 'info-feed',
    presets: ['feed-plain', 'weather-alert'],
  },
  { source: 'target-progress', type: 'gauge-card', presets: ['target-track'] },
  {
    source: 'entity-gauge',
    type: 'gauge-card',
    presets: ['arc-gauge', 'linear-bar', 'tank', 'thermometer'],
  },
  { source: 'efficiency-overview', type: '', presets: [] },
]

// 不对应参考模块的额外预设列表
const EXTRA_PRESETS = [
  'info-card:plain-grid',
  'info-list:reading-rank',
  'gauge-card:arc-spectrum',
  'gauge-card:gauge-grid',
]

/**
 * 获取指定模块类型已注册的全部预设标识列表。
 * @param type 模块类型标识
 */
function presetIds(type: string): string[] {
  const manifest = FAMILY.find((item) => item.type === type)
  return (manifest?.configPresets ?? []).map((preset) => preset.id)
}

/** 验证卡片族四个模块的基础身份属性。 */
describe('卡片族四个模块的身份', () => {
  /** 验证四个模块的类型标识与显示名称互不重复。 */
  it('四个 type 与四个名字互不相撞', () => {
    expect(new Set(FAMILY.map((item) => item.type)).size).toBe(4)
    expect(new Set(FAMILY.map((item) => item.displayName)).size).toBe(4)
    expect(FAMILY.map((item) => item.type)).toEqual([
      'info-card',
      'info-list',
      'info-feed',
      'gauge-card',
    ])
  })

  /** 验证四个模块的图标互不重复且均为有效图标名。 */
  it('四个图标在族内互不相同，且都是 DtIcon 认得的名字', () => {
    const icons = FAMILY.map((item) => item.icon ?? '')

    expect(icons).toEqual(['layout-grid', 'table', 'activity', 'gauge'])
    expect(new Set(icons).size).toBe(4)
    expect(icons.filter((name) => !isIconName(name))).toEqual([])
  })

  /** 验证四个模块均归属数据分类。 */
  it('四个都归数据类——同一族在模块库里要摆在一起', () => {
    expect(FAMILY.map((item) => item.category)).toEqual([
      '数据',
      '数据',
      '数据',
      '数据',
    ])
  })

  /** 验证四个模块均未标记为已废弃替代项。 */
  it('四个都没被判成谁的旧版', () => {
    expect(FAMILY.map((item) => item.replacedBy)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
    ])
  })
})

/** 验证参考模块覆盖表与现有预设集合的一致性。 */
describe('参考仓那 15 个模块的落点', () => {
  /** 验证覆盖表共包含 15 项且来源模块名唯一。 */
  it('十五行一个不少，参考模块名不重复', () => {
    expect(COVERAGE).toHaveLength(15)
    expect(new Set(COVERAGE.map((row) => row.source)).size).toBe(15)
  })

  /** 验证唯一未迁移项为 efficiency-overview。 */
  it('唯一不迁的是那个真依赖 echarts 的', () => {
    expect(COVERAGE.filter((row) => row.type === '')).toEqual([
      { source: 'efficiency-overview', type: '', presets: [] },
    ])
  })

  /** 验证覆盖表引用的模块与预设均实际存在。 */
  it('每一行指的都是本族真存在的模块与真存在的预设', () => {
    const missing = COVERAGE.filter((row) => row.type !== '').flatMap((row) => {
      const ids = presetIds(row.type)
      return row.presets
        .filter((id) => !ids.includes(id))
        .map((id) => `${row.type}:${id}`)
    })

    expect(missing).toEqual([])
  })

  /** 验证每套预设至多被一个参考模块认领。 */
  it('每套预设至多认领一个参考模块，认领关系不重叠', () => {
    const claimed = COVERAGE.flatMap((row) =>
      row.presets.map((id) => `${row.type}:${id}`),
    )

    expect(claimed).toHaveLength(new Set(claimed).size)
  })

  /** 验证全部未认领预设均精确列于额外预设清单中。 */
  it('族里的每套预设要么认领了一个参考模块，要么在表外那两套里', () => {
    const claimed = new Set(
      COVERAGE.flatMap((row) => row.presets.map((id) => `${row.type}:${id}`)),
    )
    const all = FAMILY.flatMap((item) =>
      presetIds(item.type).map((id) => `${item.type}:${id}`),
    )

    expect(all.filter((id) => !claimed.has(id))).toEqual(EXTRA_PRESETS)
    expect(all).toHaveLength(23)
  })
})
