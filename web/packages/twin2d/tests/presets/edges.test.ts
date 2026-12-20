/**
 * @fileoverview 预置连线样式测试，验证样式清单、描边结构、箭头与标签配置、归一化恒等及流动动画关联。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, it } from 'vitest'

import { TWIN_2D_DEFAULT_CORNER_RADIUS } from '../../src/constants'
import { normalizeEdgeStyle } from '../../src/normalizeStyles'
import {
  TWIN_2D_EDGE_PRESETS,
  TWIN_2D_EDGE_PRESET_DEFS,
  twin2dEdgePreset,
} from '../../src/presets/edges'
import { TWIN_2D_PALETTE } from '../../src/presets/palette'
import type { Twin2dEdgeStyle } from '../../src/types'

const RENDER = join(process.cwd(), 'packages', 'twin2d', 'src', 'render') // 渲染源码目录路径
const SCSS = join(RENDER, 'twin2d.scss') // 渲染样式表路径
const EDGE_LAYER = join(RENDER, 'Twin2dEdgeLayer.vue') // 连线层组件路径

// 参考预置连线样式标识、名称与主色列表
const REFERENCE: readonly (readonly [string, string, string])[] = [
  ['waste-heat', '余热', '#62ff8a'],
  ['steam', '蒸汽', '#ff5c7a'],
  ['air', '空气能', '#ff9b54'],
  ['solar', '太阳能', '#2fe9ff'],
  ['water', '水流', '#7bd5ff'],
]

/**
 * 按标识查找预置连线样式，缺失时抛出错误。
 * @param id 连线样式标识
 */
function presetOf(id: string): Twin2dEdgeStyle {
  const found = TWIN_2D_EDGE_PRESETS.find((style) => style.id === id)
  if (found === undefined) throw new Error(`没有预置连线样式 ${id}`)
  return found
}

/**
 * 读取指定路径的 UTF-8 文本内容。
 * @param path 目标文件路径
 */
function read(path: string): string {
  return readFileSync(path, 'utf8')
}

/** 验证预置连线样式清单与主色来源。 */
describe('预置连线样式的清单', () => {
  /** 验证预置连线数量与顺序一致。 */
  it('刚好 5 种，id 与文档序逐字同参考项目', () => {
    expect(TWIN_2D_EDGE_PRESETS.map((style) => style.id)).toEqual(
      REFERENCE.map(([id]) => id),
    )
  })

  /** 验证预置连线标识互不重复。 */
  it('id 不重复', () => {
    const ids = new Set(TWIN_2D_EDGE_PRESETS.map((style) => style.id))
    expect(ids.size).toBe(TWIN_2D_EDGE_PRESETS.length)
  })

  /** 验证各预置连线名称与主色匹配参考表。 */
  it.each(REFERENCE)('%s 的中文名与主色逐值', (id, name, accent) => {
    const style = presetOf(id)
    expect(style.name).toBe(name)
    expect(style.accent).toBe(accent)
  })

  /** 验证所有主色均来自统一调色板。 */
  it('主色都取自调色板，没有第二处字面 hex', () => {
    const swatches = new Set<string>(Object.values(TWIN_2D_PALETTE))
    for (const style of TWIN_2D_EDGE_PRESETS) {
      expect(swatches.has(style.accent)).toBe(true)
    }
  })

  /** 验证身份表调色板键与产出主色一致。 */
  it('身份表的调色板键与产出的主色对得上', () => {
    for (const def of TWIN_2D_EDGE_PRESET_DEFS) {
      expect(twin2dEdgePreset(def).accent).toBe(TWIN_2D_PALETTE[def.paletteKey])
    }
  })
})

/** 验证预置连线样式的内部结构与默认属性。 */
describe('一种连线的结构', () => {
  const style = presetOf('waste-heat')

  /** 验证连线包含宽底与窄芯两遍描边。 */
  it('两遍描边：宽底在下、窄芯在上', () => {
    expect(style.strokes.map((pass) => pass.id)).toEqual(['base', 'core'])
    expect(style.strokes[0]?.width).toBe(6)
    expect(style.strokes[0]?.color).toBe(
      'color-mix(in srgb, currentColor 22%, transparent)',
    )
  })

  /** 验证芯线描边参数与预期一致。 */
  it('芯线那一遍逐值同参考项目的 .topo-edge', () => {
    expect(style.strokes[1]).toEqual({
      id: 'core',
      width: 2,
      color: 'currentColor',
      dash: [10, 10],
      cap: 'round',
      join: 'round',
      opacity: 1,
      nonScaling: true,
    })
  })

  /** 验证默认走线方式与拐角半径。 */
  it('走线跟随几何层缺省，拐角半径 8', () => {
    expect(style.route).toBe('auto')
    expect(style.cornerRadius).toBe(TWIN_2D_DEFAULT_CORNER_RADIUS)
    expect(style.cornerRadius).toBe(8)
  })

  /** 验证仅末端配置箭头标记及默认参数。 */
  it('只有末端画箭头，取值逐值同参考项目', () => {
    expect(style.startMarker).toEqual({ kind: 'none' })
    expect(style.endMarker).toEqual({
      kind: 'arrow',
      size: 10,
      spread: 0.42,
      filled: true,
      opacity: 0.82,
    })
  })

  /** 验证非活跃态连线外观参数。 */
  it('非活跃档压透明度、拉直虚线，颜色沿用边色', () => {
    expect(style.inactive).toEqual({
      opacity: 0.5,
      dashOff: true,
      color: '',
    })
  })

  /** 验证标签字体与底板配置并保持缺省颜色与字距。 */
  it('标签的字色与字距刻意缺席（缺席 = 跟随边色与主题）', () => {
    expect(style.label.font).toEqual({
      family: 'var(--font-digit)',
      size: 12,
      weight: 600,
    })
    expect(style.label.box).not.toBeNull()
    expect(style.label.box?.radius).toBe('pill')
    expect(style.label.box?.pad).toEqual([2, 6, 2, 6])
    expect(style.label.box?.border.style).toBe('none')
  })

  /** 验证五种预置连线共享相同的结构配置。 */
  it('五种的结构与描边完全同形，差的只有 id / 名字 / 主色', () => {
    for (const other of TWIN_2D_EDGE_PRESETS) {
      expect(other.strokes).toEqual(style.strokes)
      expect(other.flow).toEqual(style.flow)
      expect(other.endMarker).toEqual(style.endMarker)
      expect(other.inactive).toEqual(style.inactive)
      expect(other.label).toEqual(style.label)
    }
  })
})

/** 验证全部预置连线样式满足归一化恒等。 */
describe('预置连线过一遍归一化恒等', () => {
  /** 验证单条预置连线经归一化后保持不变。 */
  it.each(TWIN_2D_EDGE_PRESETS.map((style) => [style.id, style] as const))(
    '%s',
    (_id, style) => {
      expect(normalizeEdgeStyle(style)).toEqual(style)
    },
  )
})

/** 验证预置连线流动动画配置与样式表对应关系。 */
describe('流动动画', () => {
  /** 验证全部预置连线启用一致的流动动画参数。 */
  it('五种都开流动，dash 与芯线同段长、基准 0.8s', () => {
    for (const style of TWIN_2D_EDGE_PRESETS) {
      expect(style.flow).toEqual({
        enabled: true,
        dash: [10, 10],
        durationMs: 800,
      })
    }
  })

  /** 验证虚线段数为偶数且周期总长大于零。 */
  it('dash 段数是偶数，dashoffset 终点才等于一个完整周期', () => {
    for (const style of TWIN_2D_EDGE_PRESETS) {
      const sum = style.flow.dash.reduce((total, seg) => total + seg, 0)
      expect(style.flow.dash.length % 2).toBe(0)
      expect(sum).toBeGreaterThan(0)
    }
  })

  /** 验证组件流动类名与样式表规则及关键帧名称一致。 */
  it('连线层挂的类名与 scss 里的规则、keyframes 三处对得上', () => {
    const layer = read(EDGE_LAYER)
    const scss = read(SCSS)
    const declared = /const FLOW_CLASS = '([a-z0-9-]+)'/.exec(layer)?.[1]
    expect(declared).toBeDefined()
    const rule = new RegExp(`\\.${declared ?? ''}\\s*\\{([^}]*)\\}`).exec(scss)
    expect(rule).not.toBeNull()
    const keyframes = /animation:\s*([a-z0-9-]+)/.exec(rule?.[1] ?? '')?.[1]
    expect(keyframes).toBeDefined()
    expect(scss).toContain(`@keyframes ${keyframes ?? ''}`)
  })

  /** 验证关键帧终点使用注入的 CSS 变量。 */
  it('那条 keyframes 的终点是注入进来的 --t2-dash-end，不是写死的 -20', () => {
    const scss = read(SCSS)
    const body = /@keyframes t2-dash\s*\{([\s\S]*?)\n\}/.exec(scss)?.[1] ?? ''
    expect(body).toContain('var(--t2-dash-end)')
    expect(body).not.toContain('-20')
  })
})
