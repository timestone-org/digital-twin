/** @fileoverview 验证信息牌外观预设的覆盖范围、布局保留与当前预设匹配判定。 */
import { describe, expect, it } from 'vitest'
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinPanelStyle } from '@dt/twin-config'

import {
  TWIN_PANEL_PRESETS,
  matchedPanelPreset,
} from '@/pages/TwinEditor/scripts/panelPresets'

/** 一份归一化过的缺省样式。 */
function baseStyle(): TwinPanelStyle {
  const config = normalizeTwinConfig({ panels: [{ id: 'p1', name: '牌' }] })
  const panel = config.panels[0]
  if (panel === undefined) throw new Error('缺少信息牌')
  return panel.style
}

/** 验证预设清单的默认外观、元信息唯一性与配色保留行为。 */
describe('预设清单', () => {
  /** 验证缺省信息牌样式采用信号矩阵外观与默认自适应布局。 */
  it('缺省使用信号矩阵的外观、单列、上方朝向和自适应尺寸', () => {
    expect(baseStyle()).toMatchObject({
      variant: 'matrix',
      orient: 'top',
      density: 'compact',
      columns: 1,
      width: 0,
      height: 0,
      fontScale: 1,
      scale: 1,
      scan: true,
      corners: true,
      grid: false,
      animate: true,
      pulse: false,
    })
    expect(matchedPanelPreset(baseStyle())).toBe('matrix')
  })

  /** 验证每套预设均具备非空文案、说明且标识唯一。 */
  it('每套都有 id、文案与说明，且 id 不重复', () => {
    const ids = TWIN_PANEL_PRESETS.map((preset) => preset.id)

    expect(new Set(ids).size).toBe(ids.length)
    for (const preset of TWIN_PANEL_PRESETS) {
      expect(preset.label.length).toBeGreaterThan(0)
      expect(preset.hint.length).toBeGreaterThan(0)
    }
  })

  /** 验证所有预设均不修改配色相关字段。 */
  it('一套都不动配色——主题色是按项目定的，换版式不该把它抹掉', () => {
    for (const preset of TWIN_PANEL_PRESETS) {
      expect(preset.patch).not.toHaveProperty('accent')
      expect(preset.patch).not.toHaveProperty('background')
    }
  })
})

/** 验证套用外观预设时保留既有布局设置。 */
describe('布局保留', () => {
  /** 验证套用任意预设时保留默认单列与自适应尺寸。 */
  it.each(TWIN_PANEL_PRESETS)('套用 $label 保留单列和自适应尺寸', (preset) => {
    const applied: TwinPanelStyle = { ...baseStyle(), ...preset.patch }

    expect(applied).toMatchObject({ columns: 1, width: 0, height: 0 })
  })

  /** 验证套用任意预设时保留用户自定义的全部布局属性。 */
  it.each(TWIN_PANEL_PRESETS)(
    '套用 $label 保留用户设置的全部布局',
    (preset) => {
      const current: TwinPanelStyle = {
        ...baseStyle(),
        columns: 3,
        width: 360,
        height: 180,
        orient: 'bottom',
        density: 'loose',
        fontScale: 1.35,
        scale: 1.8,
      }
      const applied: TwinPanelStyle = { ...current, ...preset.patch }

      expect(applied).toMatchObject({
        columns: 3,
        width: 360,
        height: 180,
        orient: 'bottom',
        density: 'loose',
        fontScale: 1.35,
        scale: 1.8,
      })
    },
  )
})

/** 验证预设匹配判定在不同样式组合下的准确性。 */
describe('命中判定', () => {
  /** 验证套用指定预设后能够准确识别当前命中的预设标识。 */
  it('套上一套预设后能认出是哪一套', () => {
    const preset = TWIN_PANEL_PRESETS[1]
    expect(preset).toBeDefined()
    if (preset === undefined) return

    const applied: TwinPanelStyle = { ...baseStyle(), ...preset.patch }

    expect(matchedPanelPreset(applied)).toBe(preset.id)
  })

  /** 验证修改预设未声明的字段时仍判定为命中该预设。 */
  it('预设没列的键各不相同也照样算命中', () => {
    const preset = TWIN_PANEL_PRESETS[0]
    expect(preset).toBeDefined()
    if (preset === undefined) return

    const applied: TwinPanelStyle = {
      ...baseStyle(),
      ...preset.patch,
      accent: '#ff0000',
      width: 321,
    }

    expect(matchedPanelPreset(applied)).toBe(preset.id)
  })

  /** 验证修改预设已声明的字段后不再判定为命中该预设。 */
  it('把预设列出的键改掉之后就不再声称命中', () => {
    const preset = TWIN_PANEL_PRESETS.find((item) => item.id === 'tech-hud')
    expect(preset).toBeDefined()
    if (preset === undefined) return

    const applied: TwinPanelStyle = {
      ...baseStyle(),
      ...preset.patch,
      pulse: false,
    }

    expect(matchedPanelPreset(applied)).not.toBe('tech-hud')
  })
})
