/**
 * @fileoverview 验证调色板拖放落点计算、居中新增节点与新节点初始种子契约。
 */
import { normalizeCanvas, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dNodeSize } from '@dt/twin2d'
import { describe, expect, it } from 'vitest'

import {
  addNodeAtCenter,
  twin2dNodeSeed,
  twin2dDropPoint,
} from '@/pages/Twin2dEditor/scripts/paletteDrag'
import { TWIN_2D_DEFAULT_SNAP } from '@/pages/Twin2dEditor/scripts/snapping'

// 非方形标准测试画布
const CANVAS = normalizeCanvas({
  width: 400,
  height: 200,
  grid: 20,
  showGrid: true,
})

// 边长非整格倍数的测试画布
const ODD_CANVAS = normalizeCanvas({
  width: 410,
  height: 210,
  grid: 20,
  showGrid: true,
})

const SIZE: Twin2dNodeSize = { w: 40, h: 20 } // 非方形测试节点尺寸

const HUGE: Twin2dNodeSize = { w: 900, h: 900 } // 超出画布范围的节点尺寸

const SNAP = { ...TWIN_2D_DEFAULT_SNAP, grid: CANVAS.grid } // 与画布栅格对齐的吸附配置

const FREE = { ...SNAP, enabled: false } // 关闭吸附的配置

/** 验证拖放落点居中、吸附与边界夹紧规则。 */
describe('落点', () => {
  /** 验证启用吸附时落点按中心偏移并对齐网格。 */
  it('盒摆到指针正中，再吸到最近的一格上', () => {
    expect(twin2dDropPoint({ x: 247, y: 133 }, SIZE, CANVAS, SNAP)).toEqual({
      x: 220,
      y: 120,
    })
  })

  /** 验证关闭吸附时仅做居中偏移而不对齐网格。 */
  it('关掉吸附也照样摆正中，只是不再吸格', () => {
    expect(twin2dDropPoint({ x: 247, y: 133 }, SIZE, CANVAS, FREE)).toEqual({
      x: 227,
      y: 123,
    })
  })

  /** 验证左上角越界落点被夹回原点。 */
  it('画布左上角外的那一手夹回原点', () => {
    expect(twin2dDropPoint({ x: -300, y: -40 }, SIZE, CANVAS, SNAP)).toEqual({
      x: 0,
      y: 0,
    })
  })

  /** 验证右下角越界落点夹紧至节点完全位于画布内。 */
  it('画布右下角外的那一手夹到整只盒都在画布里，两轴各夹各的', () => {
    expect(twin2dDropPoint({ x: 9000, y: 9000 }, SIZE, CANVAS, SNAP)).toEqual({
      x: CANVAS.width - SIZE.w,
      y: CANVAS.height - SIZE.h,
    })
  })

  /** 验证非整格画布上先吸附再夹紧以防节点越界。 */
  it('先吸后夹：边长不是整格数时也落在画布里', () => {
    expect(
      twin2dDropPoint({ x: 9000, y: 9000 }, SIZE, ODD_CANVAS, SNAP),
    ).toEqual({ x: ODD_CANVAS.width - SIZE.w, y: ODD_CANVAS.height - SIZE.h })
  })

  /** 验证尺寸超过画布的节点落点钳位在原点。 */
  it('比画布还大的符号落在原点，不落到负坐标上', () => {
    expect(twin2dDropPoint({ x: 200, y: 100 }, HUGE, CANVAS, SNAP)).toEqual({
      x: 0,
      y: 0,
    })
  })
})

/** 验证点击居中新增节点操作。 */
describe('点一下加在正中', () => {
  /** 验证新节点居中放置并吸附至画布网格。 */
  it('节点的中心落在画布中心附近，左上角吸在网格上', () => {
    const config = normalizeTwin2dConfig({
      canvas: { width: 800, height: 600, grid: 20 },
      styles: [{ id: 'box', size: { w: 120, h: 80 } }],
    })

    const added = addNodeAtCenter(config, 'box')

    const node = added.config.nodes.find((item) => item.id === added.id)
    expect(node).toMatchObject({ x: 340, y: 260 })
  })

  /** 验证样式不存在时不新增节点。 */
  it('样式解析不到就一个都不加', () => {
    const config = normalizeTwin2dConfig({})

    const added = addNodeAtCenter(config, 'no-such-style')

    expect(added).toEqual({ config, id: null })
  })
})

/** 验证新节点默认种子生成规则。 */
describe('新节点的种子', () => {
  /** 验证文字标注类样式携带初始标签文字而其他样式不携带。 */
  it('文字标注那一类带上起手文字，别的样式不带', () => {
    const config = normalizeTwin2dConfig({
      styles: [
        { id: 'note', name: '文字标注', category: 'label' },
        { id: 'box', name: '方块', category: 'misc' },
      ],
    })
    const [note, box] = config.styles
    if (note === undefined || box === undefined) throw new Error('夹具不全')

    expect(twin2dNodeSeed(note, { x: 0, y: 0 }).label).toBe('文字标注')
    expect(twin2dNodeSeed(box, { x: 0, y: 0 }).label).toBeUndefined()
  })
})
