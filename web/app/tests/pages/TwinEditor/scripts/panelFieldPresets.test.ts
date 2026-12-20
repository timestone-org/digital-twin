/**
 * @fileoverview 信息牌常用测点预设测试，验证标识唯一性、字段取值合法性及状态映射完整性。
 */
import { describe, expect, it } from 'vitest'

import { PANEL_FIELD_PRESETS } from '@/pages/TwinEditor/scripts/panelFieldPresets'

/** 验证信息牌测点预设清单的字段规范与状态映射配置。 */
describe('预设清单', () => {
  /** 验证预设标识唯一且标签非空。 */
  it('id 不重复，标签都不为空', () => {
    const ids = PANEL_FIELD_PRESETS.map((preset) => preset.id)

    expect(new Set(ids).size).toBe(ids.length)
    for (const preset of PANEL_FIELD_PRESETS) {
      expect(preset.label.trim().length).toBeGreaterThan(0)
    }
  })

  /** 验证预设小数位为 null 或非负整数。 */
  it('小数位要么是非负整数要么是 null', () => {
    for (const preset of PANEL_FIELD_PRESETS) {
      if (preset.decimals === null) continue
      expect(Number.isInteger(preset.decimals)).toBe(true)
      expect(preset.decimals).toBeGreaterThanOrEqual(0)
    }
  })

  /** 验证状态预设单位为空且小数位为 null。 */
  it('状态这类无量纲的量单位留空，不编一个出来', () => {
    const status = PANEL_FIELD_PRESETS.find((preset) => preset.id === 'status')

    expect(status?.unit).toBe('')
    expect(status?.decimals).toBeNull()
  })

  /** 验证温度预设包含默认单位与小数位。 */
  it('温度带单位与小数位——这正是预设要省掉的三处手填', () => {
    const temp = PANEL_FIELD_PRESETS.find(
      (preset) => preset.id === 'temperature',
    )

    expect(temp?.unit).toBe('℃')
    expect(temp?.decimals).toBe(1)
  })

  /** 验证状态、开关与故障预设包含完整的状态映射定义。 */
  it.each([
    {
      id: 'status',
      kind: 'status',
      onLabel: '运行',
      offLabel: '停止',
      onTone: 'success',
      offTone: 'neutral',
    },
    {
      id: 'switch',
      kind: 'switch',
      onLabel: '开启',
      offLabel: '关闭',
      onTone: 'success',
      offTone: 'neutral',
    },
    {
      id: 'fault',
      kind: 'status',
      onLabel: '故障',
      offLabel: '正常',
      onTone: 'danger',
      offTone: 'success',
    },
  ])(
    '$id预设带有完整状态映射',
    ({ id, kind, onLabel, offLabel, onTone, offTone }) => {
      const preset = PANEL_FIELD_PRESETS.find((item) => item.id === id)

      expect(preset).toMatchObject({
        kind,
        unit: '',
        decimals: null,
        state: {
          onValue: '1',
          offValue: '0',
          onLabel,
          offLabel,
          unknownLabel: '未知',
          onTone,
          offTone,
        },
      })
    },
  )
})
