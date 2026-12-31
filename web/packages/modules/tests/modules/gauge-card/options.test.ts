/**
 * @fileoverview 验证仪表卡片枚举取值表、映射表与各档位集合的自洽性契约。
 */
import { describe, expect, it } from 'vitest'

import {
  GAUGE_COLUMN_VALUES,
  GAUGE_COLUMNS,
  GAUGE_FILL_STYLE_VALUES,
  GAUGE_INDICATOR_VALUES,
  GAUGE_FILL_STYLES,
  GAUGE_LABEL_PLACE_VALUES,
  GAUGE_LABEL_PLACES,
  GAUGE_LABEL_TONE_COLORS,
  GAUGE_LABEL_TONE_VALUES,
  GAUGE_LABEL_TONES,
  GAUGE_LAYOUT_VALUES,
  GAUGE_LAYOUTS,
  GAUGE_READOUT_PLACE_VALUES,
  GAUGE_READOUT_PLACES,
  GAUGE_READOUT_VALUES,
  GAUGE_READOUTS,
  GAUGE_SHAPE_THICKNESS,
  GAUGE_SHAPE_VALUES,
  GAUGE_SHAPES,
  GAUGE_THICKNESS_MAX,
  GAUGE_THICKNESS_MIN,
  GAUGE_UNIT_PLACE_VALUES,
  GAUGE_UNIT_PLACES,
} from '../../../src/modules/gauge-card/options'

/** 待校验的枚举取值表描述符。 */
interface OptionTable {
  name: string
  options: readonly { readonly value: string; readonly label: string }[]
  values: readonly string[]
}

// 仪表卡片全部待检取值表集合
const TABLES: readonly OptionTable[] = [
  { name: '形状', options: GAUGE_SHAPES, values: GAUGE_SHAPE_VALUES },
  { name: '排布', options: GAUGE_LAYOUTS, values: GAUGE_LAYOUT_VALUES },
  { name: '列数', options: GAUGE_COLUMNS, values: GAUGE_COLUMN_VALUES },
  {
    name: '填充上色',
    options: GAUGE_FILL_STYLES,
    values: GAUGE_FILL_STYLE_VALUES,
  },
  { name: '读数内容', options: GAUGE_READOUTS, values: GAUGE_READOUT_VALUES },
  {
    name: '读数位置',
    options: GAUGE_READOUT_PLACES,
    values: GAUGE_READOUT_PLACE_VALUES,
  },
  {
    name: '单位位置',
    options: GAUGE_UNIT_PLACES,
    values: GAUGE_UNIT_PLACE_VALUES,
  },
  {
    name: '标签位置',
    options: GAUGE_LABEL_PLACES,
    values: GAUGE_LABEL_PLACE_VALUES,
  },
  {
    name: '标签层级',
    options: GAUGE_LABEL_TONES,
    values: GAUGE_LABEL_TONE_VALUES,
  },
]

/** 校验各取值表自身的唯一性与标签完整性。 */
describe('取值表自身自洽', () => {
  /** 确认九张取值表均已登记且表名唯一。 */
  it('一张表都没漏登记，表名也不重复', () => {
    expect(TABLES).toHaveLength(9)
    expect(new Set(TABLES.map((table) => table.name)).size).toBe(TABLES.length)
  })

  /** 确认每张表的档值唯一且非空。 */
  it('每张表的档值互不重复，也没有空档', () => {
    for (const table of TABLES) {
      const unique = new Set(table.options.map((option) => option.value))

      expect([table.name, unique.size]).toEqual([
        table.name,
        table.options.length,
      ])
      expect([table.name, table.options.every((o) => o.value !== '')]).toEqual([
        table.name,
        true,
      ])
    }
  })

  /** 确认每个选项均配置了非空展示标签。 */
  it('每一档都配了中文标签，不是把档值抄一遍', () => {
    for (const table of TABLES) {
      const named = table.options.every(
        (option) => option.label !== '' && option.label !== option.value,
      )

      expect([table.name, named]).toEqual([table.name, true])
    }
  })

  /** 确认白名单数组与选项表保持逐项同序。 */
  it('白名单与选项表逐项同序——两边手抄迟早漂，档位就静默回落了', () => {
    for (const table of TABLES) {
      expect([table.name, [...table.values]]).toEqual([
        table.name,
        table.options.map((option) => option.value),
      ])
    }
  })
})

/** 校验映射表键集合覆盖全部枚举档位。 */
describe('映射表逐档齐全', () => {
  /** 确认标签色调映射覆盖全部档位并使用主题变量。 */
  it('标签四档各有一个主题变量', () => {
    expect(Object.keys(GAUGE_LABEL_TONE_COLORS).sort()).toEqual(
      [...GAUGE_LABEL_TONE_VALUES].sort(),
    )
    expect(
      Object.values(GAUGE_LABEL_TONE_COLORS).every((color) =>
        color.startsWith('var(--'),
      ),
    ).toBe(true)
  })

  /** 确认五档形状各自对应正确的默认厚度。 */
  it('五档形状各有一个缺省厚度，逐档对回参考源码', () => {
    expect(Object.keys(GAUGE_SHAPE_THICKNESS).sort()).toEqual(
      [...GAUGE_SHAPE_VALUES].sort(),
    )
    expect(GAUGE_SHAPE_THICKNESS).toEqual({
      arc: 9,
      linear: 12,
      track: 18,
      tank: 0,
      thermometer: 0,
    })
  })

  /** 确认支持厚度的几何默认值在有效范围内，其余档位记零。 */
  it('吃厚度的三档缺省都落在可配区间里，储罐与温度计记零表示不吃厚度', () => {
    /**
     * 判断像素厚度是否落在允许区间内。
     * @param px 待检查的像素厚度
     */
    const inRange = (px: number): boolean =>
      px >= GAUGE_THICKNESS_MIN && px <= GAUGE_THICKNESS_MAX

    expect(GAUGE_THICKNESS_MIN).toBe(2)
    expect(GAUGE_THICKNESS_MAX).toBe(24)
    expect(
      (['arc', 'linear', 'track'] as const).every((shape) =>
        inRange(GAUGE_SHAPE_THICKNESS[shape]),
      ),
    ).toBe(true)
    expect(
      (['tank', 'thermometer'] as const).every(
        (shape) => GAUGE_SHAPE_THICKNESS[shape] === 0,
      ),
    ).toBe(true)
  })
})

/** 校验各组选项的档位数量与取值集合。 */
describe('档数以参考源码为准', () => {
  /** 确认形状枚举包含预期五档。 */
  it('形状五档：参考仓四档几何加那条粗轨道', () => {
    expect([...GAUGE_SHAPE_VALUES]).toEqual([
      'arc',
      'linear',
      'track',
      'tank',
      'thermometer',
    ])
  })

  /** 确认排布三档及列数字符串档值集合。 */
  it('排布三档，列数从一列起且档值一律是字符串——写成数字判不中，静默回落自动', () => {
    expect([...GAUGE_LAYOUT_VALUES]).toEqual(['auto', 'single', 'grid'])
    expect([...GAUGE_COLUMN_VALUES]).toEqual([
      'auto',
      '1',
      '2',
      '3',
      '4',
      '5',
      '6',
    ])
    expect(
      GAUGE_COLUMNS.every((option) => typeof option.value === 'string'),
    ).toBe(true)
  })

  /** 确认填充样式枚举包含预期三档。 */
  it('填充三档：纯色、按填充色调深浅的渐变、自定义色标', () => {
    expect([...GAUGE_FILL_STYLE_VALUES]).toEqual(['solid', 'gradient', 'stops'])
  })

  /** 确认读数指示样式包含填充与指针两档。 */
  it('读数指示两档', () => {
    expect([...GAUGE_INDICATOR_VALUES]).toEqual(['fill', 'needle'])
  })

  /** 确认读数内容与位置枚举取值集合。 */
  it('读数四档，量程百分比与完成率不是一个数', () => {
    expect([...GAUGE_READOUT_VALUES]).toEqual([
      'value',
      'percent',
      'both',
      'none',
    ])
    expect([...GAUGE_READOUT_PLACE_VALUES]).toEqual([
      'center',
      'beside',
      'below',
    ])
  })

  /** 确认单位位置仅包含基线与紧贴两档。 */
  it('单位两档，没有第三种贴法，也没有独占一列', () => {
    expect([...GAUGE_UNIT_PLACE_VALUES]).toEqual(['baseline', 'attached'])
    expect(GAUGE_UNIT_PLACE_VALUES).not.toContain('column')
  })

  /** 确认标签位置四档且不包含隐藏档位。 */
  it('标签四档，没有「隐藏」：留空标签文字即整行不渲染', () => {
    expect([...GAUGE_LABEL_PLACE_VALUES]).toEqual([
      'above',
      'below',
      'left',
      'right',
    ])
    expect(GAUGE_LABEL_PLACE_VALUES).not.toContain('hidden')
  })

  /** 确认标签层级包含预期四档。 */
  it('标签层级四档，与信息卡片同一套词', () => {
    expect([...GAUGE_LABEL_TONE_VALUES]).toEqual([
      'secondary',
      'primary',
      'title',
      'muted',
    ])
  })
})
