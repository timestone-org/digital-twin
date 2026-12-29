/**
 * @fileoverview 验证跨舞台 SVG 渐变标识隔离、旋转与翻转坐标系下的悬浮卡避让换算以及 badgeShape 预置变体行为。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'

import { normalizeCanvas } from '../../src/normalize'
import { normalizeNode } from '../../src/normalizeNodes'
import {
  TWIN_2D_BADGE_PRIM_ID,
  TWIN_2D_BUILTIN_NODE_STYLES,
} from '../../src/presets'
import Twin2dStage from '../../src/render/Twin2dStage.vue'
import { flipHoverPopups } from '../../src/render/hoverPopupFlip'
import { pin } from '../../src/testing/layoutPin'
import type { Twin2dNodeStyle } from '../../src/types'
import { applyVariants, nodeFields } from '../../src/variants'

// 渐变填充测试节点样式
const GRADIENT_STYLE: Twin2dNodeStyle = {
  id: 'grad-box',
  name: '渐变测试盒',
  category: 'misc',
  size: { w: 120, h: 80 },
  accent: 'var(--accent)',
  defaultStatus: 'hidden',
  outline: { kind: 'rect', r: 8 },
  slots: [],
  ports: [],
  variants: [],
  prims: [
    {
      id: 'body',
      kind: 'vec',
      at: { kind: 'fill', inset: [0, 0, 0, 0] },
      size: { w: 'auto', h: 'auto' },
      minWidth: null,
      maxWidth: null,
      z: 0,
      opacity: 1,
      hidden: false,
      when: null,
      anim: null,
      transition: null,
      rotate: 0,
      scale: 1,
      transformOrigin: '50% 50%',
      pointerEvents: 'none',
      keepUpright: false,
      coord: 'px',
      shape: { kind: 'rect', x: 0, y: 0, w: 120, h: 80, rx: 4 },
      fill: { kind: 'gradient', id: 'g1' },
      strokes: [],
      gradients: [
        {
          kind: 'linear',
          id: 'g1',
          x1: 0,
          y1: 0,
          x2: 1,
          y2: 1,
          stops: [
            { id: 's0', color: 'var(--surface-panel)', at: 0 },
            { id: 's1', color: 'var(--t2-accent)', at: 1 },
          ],
        },
      ],
      stretch: false,
    },
  ],
}

afterEach(() => {
  document.body.innerHTML = ''
})

/**
 * 构造带有指定 CSS 变换的舞台与悬浮卡测试 DOM 结构。
 * @param transformCss 应用于节点元素的 CSS transform 字符串
 */
function buildTransformedStage(transformCss: string): {
  node: HTMLElement
  popup: HTMLElement
} {
  const stage = document.createElement('div')
  stage.className = 't2-stage'
  const viewport = document.createElement('div')
  viewport.className = 't2-stage__viewport'
  const node = document.createElement('div')
  node.style.transform = transformCss
  const popup = document.createElement('div')
  popup.style.position = 'absolute'
  popup.style.opacity = '0'
  popup.style.pointerEvents = 'none'
  node.append(popup)
  viewport.append(node)
  stage.append(viewport)
  document.body.append(stage)
  pin(stage, 0, 600)
  pin(viewport, 0, 600, 1200)
  pin(node, 500, 60)
  pin(popup, 570, 80, 160)
  return { node, popup }
}

/** 验证多舞台共存时的 SVG 渐变标识隔离契约。 */
describe('Twin2dStage 跨舞台 SVG 渐变 ID 隔离', () => {
  /** 验证同一文档内挂载两个包含同名节点的舞台时渐变 DOM 标识互不冲突。 */
  it('同一文档内挂载两个含同名节点的舞台时不产生重复渐变 DOM ID', () => {
    const node = normalizeNode({
      id: 'pump-1',
      styleId: GRADIENT_STYLE.id,
      x: 40,
      y: 40,
    })
    expect(node).not.toBeNull()
    const stageProps = {
      canvas: normalizeCanvas({ width: 400, height: 300 }),
      nodes: node === null ? [] : [node],
      edges: [],
      marks: [],
      nodeStyles: [GRADIENT_STYLE],
      edgeStyles: [],
    }

    const pair = mount(
      defineComponent({
        /** 挂载一对共享相同节点配置的舞台组件。 */
        setup() {
          return () =>
            h('div', [h(Twin2dStage, stageProps), h(Twin2dStage, stageProps)])
        },
      }),
      { attachTo: document.body },
    )

    const stages = pair.findAllComponents(Twin2dStage)
    expect(stages).toHaveLength(2)
    const first = stages[0]
    const second = stages[1]
    expect(first).toBeDefined()
    expect(second).toBeDefined()
    if (first === undefined || second === undefined) return

    const firstIds = first
      .findAll('.t2-node linearGradient, .t2-node radialGradient')
      .map((el) => el.attributes('id') ?? '')
    const secondIds = second
      .findAll('.t2-node linearGradient, .t2-node radialGradient')
      .map((el) => el.attributes('id') ?? '')
    expect(firstIds).toHaveLength(1)
    expect(secondIds).toHaveLength(1)
    expect(firstIds[0]).not.toBe(secondIds[0])
    expect(first.find('.t2-node rect').attributes('fill')).toBe(
      `url(#${firstIds[0]})`,
    )
    expect(second.find('.t2-node rect').attributes('fill')).toBe(
      `url(#${secondIds[0]})`,
    )

    pair.unmount()
  })
})

/** 验证旋转与翻转坐标系下悬浮卡避让的逆变换换算。 */
describe('flipHoverPopups 旋转与翻转坐标系逆变换', () => {
  /** 验证垂直翻转与 180 度旋转节点下悬浮卡仍沿屏幕方向向上翻转。 */
  it('flipY 与 rotate(180deg) 反向补偿局部 dy，避免继续把悬浮卡推离舞台', () => {
    const flipped = buildTransformedStage(
      'translate(10px, 20px) rotate(0deg) scale(1, -1)',
    )
    flipHoverPopups(flipped.node)
    expect(flipped.popup.style.getPropertyValue('translate')).toBe('0 320px')

    const rotated180 = buildTransformedStage(
      'translate(10px, 20px) rotate(180deg) scale(1, 1)',
    )
    flipHoverPopups(rotated180.node)
    expect(rotated180.popup.style.getPropertyValue('translate')).toBe('0 320px')
  })

  /** 验证 90 度与 270 度旋转节点将位移映射回对应的局部横向轴。 */
  it('rotate(90deg) 与 rotate(270deg) 映回局部横向轴，保证屏幕方向仍垂直翻转', () => {
    const rotated90 = buildTransformedStage(
      'translate(10px, 20px) rotate(90deg) scale(1, 1)',
    )
    flipHoverPopups(rotated90.node)
    expect(rotated90.popup.style.getPropertyValue('translate')).toBe('-320px 0')

    const rotated270 = buildTransformedStage(
      'translate(10px, 20px) rotate(270deg) scale(1, 1)',
    )
    flipHoverPopups(rotated270.node)
    expect(rotated270.popup.style.getPropertyValue('translate')).toBe('320px 0')
  })

  /** 验证矩阵写法、单参缩放及计算样式变换下的悬浮卡避让换算。 */
  it('支持解析 matrix(...) 与单参 scale(-1)，并可从计算样式读取无内联 transform 的矩阵', () => {
    const matrix90 = buildTransformedStage('matrix(0, 1, -1, 0, 10, 20)')
    flipHoverPopups(matrix90.node)
    expect(matrix90.popup.style.getPropertyValue('translate')).toBe('-320px 0')

    const uniformFlip = buildTransformedStage('scale(-1)')
    flipHoverPopups(uniformFlip.node)
    expect(uniformFlip.popup.style.getPropertyValue('translate')).toBe(
      '0 320px',
    )

    const styleEl = document.createElement('style')
    styleEl.textContent =
      '.t2-computed-flip { transform: matrix(1, 0, 0, -1, 0, 0); }'
    document.head.append(styleEl)
    try {
      const fromCss = buildTransformedStage('')
      fromCss.node.className = 't2-computed-flip'
      flipHoverPopups(fromCss.node)
      expect(fromCss.popup.style.getPropertyValue('translate')).toBe('0 320px')
    } finally {
      styleEl.remove()
    }
  })

  /** 验证奇异矩阵与非有限数变换参数安全回退至原始未旋转位移。 */
  it('退化奇异矩阵与非有限数变换参数安全回退到未旋转的原始位移', () => {
    const singular = buildTransformedStage('matrix(0, 0, 0, 0, 0, 0)')
    flipHoverPopups(singular.node)
    expect(singular.popup.style.getPropertyValue('translate')).toBe('0 -320px')

    const nonFiniteMatrix = buildTransformedStage(
      'matrix(1e999, 0, 0, 1, 0, 0)',
    )
    flipHoverPopups(nonFiniteMatrix.node)
    expect(nonFiniteMatrix.popup.style.getPropertyValue('translate')).toBe(
      '0 -320px',
    )

    const overflowed = buildTransformedStage('rotate(1e999deg) scale(1, 1)')
    flipHoverPopups(overflowed.node)
    expect(overflowed.popup.style.getPropertyValue('translate')).toBe(
      '0 -320px',
    )
  })
})

/** 验证内置设备样式中 badgeShape 预置变体的生效情况。 */
describe('badgeShape 内置预置变体生效', () => {
  /** 验证全部带角标的内置设备样式支持方角与菱形角标变体及文字反旋。 */
  it('全部带角标的内置设备样式对 square 与 diamond 均覆盖角标形状与菱形反旋文字', () => {
    const chromeStyles = TWIN_2D_BUILTIN_NODE_STYLES.filter((style) =>
      style.prims.some((prim) => prim.id === TWIN_2D_BADGE_PRIM_ID),
    )
    expect(chromeStyles).toHaveLength(11)
    for (const style of chromeStyles) {
      const squareNode = normalizeNode({
        id: 'n1',
        styleId: style.id,
        badge: '1',
        badgeShape: 'square',
      })
      const diamondNode = normalizeNode({
        id: 'n1',
        styleId: style.id,
        badge: '1',
        badgeShape: 'diamond',
      })
      expect(squareNode).not.toBeNull()
      expect(diamondNode).not.toBeNull()
      if (squareNode === null || diamondNode === null) continue

      const squareOut = applyVariants(style.prims, style.variants, {
        status: 'online',
        states: new Set(),
        tags: new Map(),
        slots: new Map(),
        fields: nodeFields(squareNode),
      })
      const diamondOut = applyVariants(style.prims, style.variants, {
        status: 'online',
        states: new Set(),
        tags: new Map(),
        slots: new Map(),
        fields: nodeFields(diamondNode),
      })
      const squareBadge = squareOut.prims.find(
        (prim) => prim.id === TWIN_2D_BADGE_PRIM_ID,
      )
      const diamondBadge = diamondOut.prims.find(
        (prim) => prim.id === TWIN_2D_BADGE_PRIM_ID,
      )
      expect(squareBadge?.kind).toBe('box')
      if (squareBadge?.kind === 'box') {
        expect(typeof squareBadge.radius).toBe('number')
      }
      expect(diamondBadge?.kind).toBe('box')
      if (diamondBadge?.kind === 'box') {
        expect(typeof diamondBadge.radius).toBe('number')
        expect(diamondBadge.rotate).toBe(45)
        const textChild = diamondBadge.children.find(
          (prim) => prim.id === 'badge-text',
        )
        expect(textChild?.rotate).toBe(-45)
      }
    }
  })
})
