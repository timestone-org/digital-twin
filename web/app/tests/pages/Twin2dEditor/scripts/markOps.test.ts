/** @fileoverview 2D 标注增删改、复制、层序与对齐分布纯函数契约测试。 */
import { normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  addMark,
  alignMarks,
  distributeMarks,
  duplicateMarks,
  orderMarks,
  removeMarks,
  updateMark,
} from '@/pages/Twin2dEditor/scripts/markOps'

/**
 * 创建按调用次序递增发号的 ID 生成器。
 * @param prefix ID 前缀
 */
function idSeries(prefix: string): () => string {
  let seq = 0
  return () => {
    seq += 1
    return `${prefix}${seq}`
  }
}

/** 构造包含两条矩形标注与一条辅助线标注的基准配置。 */
function configOf(): Twin2dConfig {
  return normalizeTwin2dConfig({
    marks: [
      { id: 'm1', kind: 'rect', x: 0, y: 0, w: 40, h: 20 },
      { id: 'm2', kind: 'rect', x: 100, y: 60, w: 20, h: 40 },
      { id: 'm3', kind: 'line', x: 10, y: 10, x2: 50, y2: 30 },
    ],
  })
}

/**
 * 提取配置中全部标注的 ID 列表。
 * @param config 画布配置
 */
function idsOf(config: Twin2dConfig): string[] {
  return config.marks.map((mark) => mark.id)
}

/** 验证标注新增行为。 */
describe('新增', () => {
  /** 验证三类标注均默认生成在画布中心并追加至末尾。 */
  it('三档各落一条，摆在画布正中，追加在末尾', () => {
    const base = normalizeTwin2dConfig({
      canvas: { width: 800, height: 600 },
      marks: [{ id: 'm1', kind: 'rect' }],
    })
    const make = idSeries('mark-')

    const rect = addMark(base, 'rect', make)
    const line = addMark(rect.config, 'line', make)
    const text = addMark(line.config, 'text', make)

    expect(idsOf(text.config)).toEqual(['m1', 'mark-1', 'mark-2', 'mark-3'])
    const [, box, rule, word] = text.config.marks
    expect(box).toMatchObject({ kind: 'rect', x: 340, y: 260, w: 120, h: 80 })
    expect(rule).toMatchObject({ kind: 'line', x: 340, y: 300, x2: 460 })
    expect(rule?.y2).toBe(300)
    expect(word?.kind).toBe('text')
    expect(word?.text).not.toBe('')
    expect(text.id).toBe('mark-3')
  })

  /** 验证奇数尺寸画布上新增标注坐标取整。 */
  it('画布边长是奇数时落点取整，不落在半像素上', () => {
    const base = normalizeTwin2dConfig({ canvas: { width: 1229, height: 691 } })

    const added = addMark(base, 'rect', idSeries('mark-'))

    const mark = added.config.marks[0]
    expect(Number.isInteger(mark?.x)).toBe(true)
    expect(Number.isInteger(mark?.y)).toBe(true)
  })

  /** 验证生成 ID 与既有标注冲突时自动重新发号。 */
  it('id 撞了就再发一个', () => {
    const base = normalizeTwin2dConfig({
      marks: [{ id: 'mark-1', kind: 'rect' }],
    })

    const added = addMark(base, 'rect', idSeries('mark-'))

    expect(added.id).toBe('mark-2')
  })
})

/** 验证标注属性更新行为。 */
describe('改值', () => {
  /** 验证更新仅作用于目标标注。 */
  it('只换被点名的那一条', () => {
    const next = updateMark(configOf(), 'm2', { text: '机房', opacity: 0.5 })

    expect(next.marks[1]?.text).toBe('机房')
    expect(next.marks[1]?.opacity).toBe(0.5)
    expect(next.marks[0]?.text).toBe('')
  })

  /** 验证目标标注不存在时原样返回配置引用。 */
  it('标注不在就原样返回入参那个引用', () => {
    const config = configOf()

    expect(updateMark(config, 'nope', { text: 'x' })).toBe(config)
  })

  /** 验证更新文本时保留尾随空格。 */
  it('改值不过归一化，用户敲的空格留得住', () => {
    expect(updateMark(configOf(), 'm1', { text: '一区 ' }).marks[0]?.text).toBe(
      '一区 ',
    )
  })
})

/** 验证标注复制与位移行为。 */
describe('复制', () => {
  /** 验证复制标注插入原件后方并应用位移。 */
  it('副本插在原件后面并带上位移', () => {
    const next = duplicateMarks(
      configOf(),
      ['m1'],
      { x: 5, y: 7 },
      idSeries('copy'),
    )

    expect(next.ids).toEqual(['copy1'])
    expect(idsOf(next.config)).toEqual(['m1', 'copy1', 'm2', 'm3'])
    expect(next.config.marks[1]?.x).toBe(5)
    expect(next.config.marks[1]?.y).toBe(7)
  })

  /** 验证复制辅助线标注时两端坐标同步位移。 */
  it('辅助线的两端一起挪', () => {
    const next = duplicateMarks(configOf(), ['m3'], { x: 5, y: 5 }).config
    const copy = next.marks[3]

    expect(copy?.x).toBe(15)
    expect(copy?.y).toBe(15)
    expect(copy?.x2).toBe(55)
    expect(copy?.y2).toBe(35)
  })

  /** 验证未命中任何标注时原样返回配置引用。 */
  it('一条都没点中时原样返回入参那个引用', () => {
    const config = configOf()

    expect(duplicateMarks(config, ['nope'], { x: 1, y: 1 }).config).toBe(config)
  })

  /** 验证复制结果再次归一化保持一致。 */
  it('改完再归一化不变形', () => {
    const next = duplicateMarks(configOf(), ['m2'], { x: 4, y: 4 }).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证标注删除行为。 */
describe('删除', () => {
  /** 验证删除标注不影响节点与连线。 */
  it('删标注不级联到别处', () => {
    const next = removeMarks(configOf(), ['m1', 'm3'])

    expect(idsOf(next.config)).toEqual(['m2'])
    expect(next.removed.marks).toEqual(['m1', 'm3'])
    expect(next.removed.nodes).toEqual([])
    expect(next.removed.edges).toEqual([])
  })

  /** 验证删除不存在的标注时原样返回配置引用。 */
  it('一条都没点中时原样返回入参那个引用', () => {
    const config = configOf()
    const next = removeMarks(config, ['nope'])

    expect(next.config).toBe(config)
    expect(next.removed.marks).toEqual([])
  })

  /** 验证删除结果再次归一化保持一致。 */
  it('改完再归一化不变形', () => {
    const next = removeMarks(configOf(), ['m2']).config

    expect(normalizeTwin2dConfig(next)).toEqual(next)
  })
})

/** 验证标注层序调整行为。 */
describe('层序', () => {
  /** 验证置顶移至末尾且置底移至表头。 */
  it('置顶挪到末尾、置底挪到表头', () => {
    expect(idsOf(orderMarks(configOf(), ['m1'], 'front'))).toEqual([
      'm2',
      'm3',
      'm1',
    ])
    expect(idsOf(orderMarks(configOf(), ['m3'], 'back'))).toEqual([
      'm3',
      'm1',
      'm2',
    ])
  })

  /** 验证上移与下移每次移动一层。 */
  it('上下各挪一层', () => {
    expect(idsOf(orderMarks(configOf(), ['m1'], 'forward'))).toEqual([
      'm2',
      'm1',
      'm3',
    ])
    expect(idsOf(orderMarks(configOf(), ['m3'], 'backward'))).toEqual([
      'm1',
      'm3',
      'm2',
    ])
  })

  /** 验证无法继续移动时原样返回配置引用。 */
  it('挪不动时原样返回入参那个引用', () => {
    const config = configOf()

    expect(orderMarks(config, ['m3'], 'front')).toBe(config)
  })
})

/** 验证标注对齐与等距分布行为。 */
describe('对齐与分布', () => {
  /** 验证左对齐仅移动被选中的标注。 */
  it('按左边对齐，没点中的不动', () => {
    const next = alignMarks(configOf(), ['m1', 'm2'], 'left')

    expect(next.marks.map((mark) => mark.x)).toEqual([0, 0, 10])
  })

  /** 验证辅助线标注右对齐时两端坐标同步平移。 */
  it('辅助线按右边对齐时两端一起挪', () => {
    const next = alignMarks(configOf(), ['m2', 'm3'], 'right')
    const line = next.marks[2]

    expect(line?.x).toBe(80)
    expect(line?.x2).toBe(120)
  })

  /** 验证三条标注沿横轴等距分布。 */
  it('三条沿横轴摆成等距', () => {
    const config = normalizeTwin2dConfig({
      marks: [
        { id: 'm1', kind: 'rect', x: 0, y: 0, w: 10, h: 10 },
        { id: 'm2', kind: 'rect', x: 20, y: 0, w: 10, h: 10 },
        { id: 'm3', kind: 'rect', x: 100, y: 0, w: 10, h: 10 },
      ],
    })

    const next = distributeMarks(config, ['m1', 'm2', 'm3'], 'x')

    expect(next.marks.map((mark) => mark.x)).toEqual([0, 50, 100])
  })

  /** 验证无需移动时原样返回配置引用。 */
  it('一步都不用挪时原样返回入参那个引用', () => {
    const config = configOf()

    expect(alignMarks(config, ['m1'], 'left')).toBe(config)
    expect(distributeMarks(config, ['m1', 'm2'], 'x')).toBe(config)
  })
})
