/**
 * @fileoverview 标注归一化测试，验证标注类型闭合、默认值补全与字体键保留策略。
 */
import { describe, expect, it } from 'vitest'

import { normalizeMark, normalizeMarks } from '../src/normalizeMarks'

/**
 * 构造测试用原始标注对象。
 * @param patch 需要覆盖的标注字段
 */
function markRaw(patch: Record<string, unknown>): Record<string, unknown> {
  return { id: 'm1', kind: 'rect', ...patch }
}

/** 验证标注身份校验与类型档位过滤。 */
describe('标注身份与档位', () => {
  /** 验证缺失字段按默认契约补全。 */
  it('补全全部键，缺省与参考项目逐值对齐', () => {
    expect(normalizeMark({ id: 'm1', kind: 'rect' })).toEqual({
      id: 'm1',
      kind: 'rect',
      x: 0,
      y: 0,
      w: 120,
      h: 80,
      x2: 0,
      y2: 0,
      text: '',
      font: {},
      labelPos: 'top',
      labelAlignH: 'center',
      labelAlignV: 'top',
      stroke: '',
      fill: '',
      strokeWidth: 2,
      strokeDash: false,
      opacity: 1,
      zOrder: 'below',
      nonScalingStroke: false,
    })
  })

  /** 验证合法类型均保留且未知类型被丢弃。 */
  it('三档 kind 都收，认不出的丢弃整条', () => {
    expect(normalizeMark(markRaw({ kind: 'line' }))?.kind).toBe('line')
    expect(normalizeMark(markRaw({ kind: 'text' }))?.kind).toBe('text')
    expect(normalizeMark(markRaw({ kind: 'circle' }))).toBeNull()
    expect(normalizeMark(markRaw({ kind: 3 }))).toBeNull()
    expect(normalizeMark({ id: 'm1' })).toBeNull()
  })

  /** 验证非对象或空标识的标注被丢弃。 */
  it('不是对象、或 id 缺失，丢弃整条', () => {
    expect(normalizeMark(null)).toBeNull()
    expect(normalizeMark(['rect'])).toBeNull()
    expect(normalizeMark(markRaw({ id: '  ' }))).toBeNull()
  })

  /** 验证数字标识会转为字符串保留。 */
  it('数字 id 走 String() 收', () => {
    expect(normalizeMark(markRaw({ id: 12 }))?.id).toBe('12')
  })
})

/** 验证标注几何坐标与尺寸默认值。 */
describe('几何与缺省', () => {
  /** 验证非法坐标回退为零。 */
  it('坐标取有限数，取不到回 0', () => {
    const mark = normalizeMark(markRaw({ x: '15', y: Number.NaN }))
    expect(mark?.x).toBe(15)
    expect(mark?.y).toBe(0)
  })

  /** 验证非正宽高回退到默认尺寸。 */
  it('宽高必须 > 0，0 与负数回缺省', () => {
    expect(normalizeMark(markRaw({ w: 0, h: -4 }))).toMatchObject({
      w: 120,
      h: 80,
    })
    expect(normalizeMark(markRaw({ w: 300, h: 200 }))).toMatchObject({
      w: 300,
      h: 200,
    })
  })

  /** 验证未指定终点时默认与起点重合。 */
  it('辅助线的终点缺省落在起点上，不横穿画布连到原点', () => {
    const mark = normalizeMark(markRaw({ kind: 'line', x: 400, y: 250 }))
    expect(mark).toMatchObject({ x2: 400, y2: 250 })
  })

  /** 验证显式给出的终点坐标被保留。 */
  it('给了终点就用给的', () => {
    const mark = normalizeMark(
      markRaw({ kind: 'line', x: 400, y: 250, x2: 500, y2: 260 }),
    )
    expect(mark).toMatchObject({ x2: 500, y2: 260 })
  })
})

/** 验证标注外观属性的归一化。 */
describe('外观', () => {
  /** 验证空白或非法描边与填充归一为空串。 */
  it('描边与填充留空表示由渲染层回退，不在文档里写死主题色', () => {
    expect(normalizeMark(markRaw({ stroke: '  ', fill: 7 }))).toMatchObject({
      stroke: '',
      fill: '',
    })
    expect(
      normalizeMark(markRaw({ stroke: ' var(--x) ', fill: '#123' })),
    ).toMatchObject({ stroke: 'var(--x)', fill: '#123' })
  })

  /** 验证线宽限制为非负数且非法值回退默认值。 */
  it('线宽压回非负，取不到数回缺省 2', () => {
    expect(normalizeMark(markRaw({ strokeWidth: -3 }))?.strokeWidth).toBe(0)
    expect(normalizeMark(markRaw({ strokeWidth: 0 }))?.strokeWidth).toBe(0)
    expect(normalizeMark(markRaw({ strokeWidth: 6 }))?.strokeWidth).toBe(6)
    expect(normalizeMark(markRaw({ strokeWidth: 'x' }))?.strokeWidth).toBe(2)
  })

  /** 验证不透明度限制在 0 到 1 之间。 */
  it('不透明度夹到 [0,1]', () => {
    expect(normalizeMark(markRaw({ opacity: 2 }))?.opacity).toBe(1)
    expect(normalizeMark(markRaw({ opacity: -1 }))?.opacity).toBe(0)
    expect(normalizeMark(markRaw({ opacity: 0.4 }))?.opacity).toBe(0.4)
  })

  /** 验证虚线与等宽描边开关仅接受布尔值。 */
  it('两个开关只认真布尔', () => {
    expect(
      normalizeMark(markRaw({ strokeDash: true, nonScalingStroke: true })),
    ).toMatchObject({ strokeDash: true, nonScalingStroke: true })
    expect(
      normalizeMark(markRaw({ strokeDash: 1, nonScalingStroke: 'true' })),
    ).toMatchObject({ strokeDash: false, nonScalingStroke: false })
  })

  /** 验证层级顺序仅接受合法取值并默认置于下方。 */
  it('上下两档 zOrder 都收，认不出沉到节点层之下', () => {
    expect(normalizeMark(markRaw({ zOrder: 'above' }))?.zOrder).toBe('above')
    expect(normalizeMark(markRaw({ zOrder: 'middle' }))?.zOrder).toBe('below')
  })
})

/** 验证标注标签排版字段的归一化。 */
describe('标签排版', () => {
  /** 验证位置与对齐方式识别合法值并回退默认值。 */
  it('三档位置与两轴对齐都收，认不出各回自己的缺省', () => {
    expect(
      normalizeMark(
        markRaw({
          labelPos: 'inside',
          labelAlignH: 'right',
          labelAlignV: 'middle',
        }),
      ),
    ).toMatchObject({
      labelPos: 'inside',
      labelAlignH: 'right',
      labelAlignV: 'middle',
    })
    expect(
      normalizeMark(
        markRaw({
          labelPos: 'left',
          labelAlignH: 'justify',
          labelAlignV: 'center',
        }),
      ),
    ).toMatchObject({
      labelPos: 'top',
      labelAlignH: 'center',
      labelAlignV: 'top',
    })
  })

  /** 验证标签文字去除首尾空白并丢弃非字符串。 */
  it('文字取 trim 后的值', () => {
    expect(normalizeMark(markRaw({ kind: 'text', text: ' N1 ' }))?.text).toBe(
      'N1',
    )
    expect(normalizeMark(markRaw({ text: 9 }))?.text).toBe('')
  })
})

/** 验证标注字体配置的归一化。 */
describe('标签字体', () => {
  /** 验证非法或缺失的字体配置归一为空对象。 */
  it('字体不是对象时是一份空值 = 整份跟随主题', () => {
    expect(normalizeMark(markRaw({ font: 'PingFang' }))?.font).toEqual({})
    expect(normalizeMark(markRaw({}))?.font).toEqual({})
  })

  /** 验证各字体字段保留规则及字重多类型输入。 */
  it('五个键各自收，字重同时收数与串', () => {
    const font = normalizeMark(
      markRaw({
        font: {
          family: ' PingFang SC ',
          size: 16,
          weight: 600,
          letterSpacing: -0.2,
          color: ' #fff ',
        },
      }),
    )?.font
    expect(font).toEqual({
      family: 'PingFang SC',
      size: 16,
      weight: 600,
      letterSpacing: -0.2,
      color: '#fff',
    })
    expect(
      normalizeMark(markRaw({ font: { weight: ' bold ' } }))?.font,
    ).toEqual({
      weight: 'bold',
    })
  })

  /** 验证无效字体属性保持缺席而不填充默认值。 */
  it('取不到的键一律缺席，不补成空串或 0', () => {
    const font = normalizeMark(
      markRaw({
        font: {
          family: '   ',
          size: 0,
          weight: Number.NaN,
          letterSpacing: 'x',
          color: 5,
        },
      }),
    )?.font
    expect(font).toEqual({})
    expect(Object.keys(font ?? {})).toHaveLength(0)
  })

  /** 验证负字号被视为缺席。 */
  it('负字号也当没给（负字号会让整行字消失且不报错）', () => {
    expect(normalizeMark(markRaw({ font: { size: -12 } }))?.font).toEqual({})
  })
})

/** 验证标注列表的批量归一化。 */
describe('整份标注列表', () => {
  /** 验证非数组输入返回空列表。 */
  it('非数组是空列表', () => {
    expect(normalizeMarks(undefined)).toEqual([])
  })

  /** 验证非法条目被过滤且其余保持原顺序。 */
  it('丢弃脏条目，其余保持文档序', () => {
    const marks = normalizeMarks([
      markRaw({ id: 'm1' }),
      null,
      markRaw({ id: 'm2', kind: 'blob' }),
      markRaw({ id: 'm3', kind: 'line' }),
    ])
    expect(marks.map((mark) => mark.id)).toEqual(['m1', 'm3'])
  })

  /** 验证重复标识仅保留首次出现的标注。 */
  it('同 id 只留最先出现的一条', () => {
    const marks = normalizeMarks([
      markRaw({ id: 'm1', text: '先' }),
      markRaw({ id: 'm1', text: '后' }),
    ])
    expect(marks).toHaveLength(1)
    expect(marks[0]?.text).toBe('先')
  })
})
