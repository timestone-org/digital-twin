/**
 * @fileoverview 验证悬浮卡避让逻辑对透明浮层的挑选、缩放位移换算、箭头镜像与复原行为。
 */
import { afterEach, describe, expect, it } from 'vitest'

import {
  flipHoverPopups,
  resetHoverPopups,
} from '../../src/render/hoverPopupFlip'
import { pin } from '../../src/testing/layoutPin'

/** 构造包含舞台、视口、节点、悬浮卡、箭头与常显药丸的测试 DOM 结构。 */
function buildStage(): {
  stage: HTMLElement
  node: HTMLElement
  popup: HTMLElement
  arrow: SVGElement
  pill: HTMLElement
} {
  const stage = document.createElement('div')
  stage.className = 't2-stage'
  const viewport = document.createElement('div')
  viewport.className = 't2-stage__viewport'
  const node = document.createElement('div')
  const popup = document.createElement('div')
  popup.style.position = 'absolute'
  popup.style.opacity = '0'
  popup.style.pointerEvents = 'none'
  const arrow = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  arrow.style.position = 'absolute'
  const pill = document.createElement('div')
  pill.style.position = 'absolute'
  pill.style.opacity = '1'
  pill.style.pointerEvents = 'none'
  popup.append(arrow)
  node.append(popup, pill)
  viewport.append(node)
  stage.append(viewport)
  document.body.append(stage)
  pin(stage, 0, 600)
  pin(viewport, 0, 600, 1200)
  pin(node, 500, 60)
  pin(popup, 570, 80, 160)
  pin(arrow, 566, 8)
  pin(pill, 570, 80)
  return { stage, node, popup, arrow, pill }
}

afterEach(() => {
  document.body.innerHTML = ''
})

/** 验证 flipHoverPopups 与 resetHoverPopups 的避让和复原行为。 */
describe('flipHoverPopups', () => {
  /** 验证越界悬浮卡翻转到节点上方并按舞台缩放换算位移。 */
  it('把越界的卡片翻到节点上方，位移按舞台缩放换回设计像素', () => {
    const { node, popup } = buildStage()
    flipHoverPopups(node)
    expect(popup.style.getPropertyValue('translate')).toBe('0 -320px')
  })

  /** 验证箭头随悬浮卡翻转进行对折位移与竖向镜像。 */
  it('箭头以卡片中线对折并竖向镜像', () => {
    const { node, arrow } = buildStage()
    flipHoverPopups(node)
    expect(arrow.style.getPropertyValue('translate')).toBe('0 160px')
    expect(arrow.style.getPropertyValue('scale')).toBe('1 -1')
  })

  /** 验证常显图元不参与悬浮卡避让位移。 */
  it('常显的图元不挪', () => {
    const { node, pill } = buildStage()
    flipHoverPopups(node)
    expect(pill.style.getPropertyValue('translate')).toBe('')
  })

  /** 验证复原操作清除所有避让位移、镜像与标记。 */
  it('复原时摘掉全部挪动', () => {
    const { node, popup, arrow } = buildStage()
    flipHoverPopups(node)
    resetHoverPopups(node)
    expect(popup.style.getPropertyValue('translate')).toBe('')
    expect(arrow.style.getPropertyValue('scale')).toBe('')
    expect(node.querySelector('[data-t2-flipped]')).toBeNull()
  })

  /** 验证节点不在舞台容器内时不执行避让位移。 */
  it('不在舞台里什么都不做', () => {
    const node = document.createElement('div')
    const popup = document.createElement('div')
    popup.style.cssText = 'position:absolute;opacity:0;pointer-events:none'
    node.append(popup)
    flipHoverPopups(node)
    expect(popup.style.getPropertyValue('translate')).toBe('')
  })
})
