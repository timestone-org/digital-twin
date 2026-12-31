/**
 * @fileoverview 验证编辑器画布排版对节点矩形展开、容器内缩、孤立节点报告与内容区尺寸的计算契约。
 */
import { describe, expect, it } from 'vitest'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'
import { CONTAINER_CONFIG_KEY } from '@dt/modules'

import { contentSizeOf, layoutFrames } from '@/features/dashboard/editorLayout'

const PAD = 10 // 测试容器四边内缩像素

// 测试用容器模块清单
const CONTAINER: ModuleManifest = {
  type: 'demo-box',
  displayName: '演示容器',
  category: '演示',
  isContainer: true,
  defaultSize: { width: 400, height: 200 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

// 测试用叶子模块清单
const LEAF: ModuleManifest = {
  ...CONTAINER,
  type: 'demo-leaf',
  isContainer: false,
}

/**
 * 按模块类型返回对应的测试清单。
 * @param moduleType 模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === CONTAINER.type) return CONTAINER
  if (moduleType === LEAF.type) return LEAF
  return undefined
}

/**
 * 构造测试用大屏节点。
 * @param over 需要覆盖的节点属性
 */
function node(over: Partial<DashboardNodePayload> = {}): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: LEAF.type,
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

/** 验证画布排版的坐标展开、可见性继承、排序与孤立节点处理。 */
describe('排版', () => {
  /** 验证顶层节点矩形与自身坐标尺寸一致。 */
  it('顶层节点的矩形就是它自己的坐标', () => {
    const { frames } = layoutFrames([node({ x: 30, y: 40 })], getManifest)

    expect(frames[0]).toMatchObject({
      id: 'n1',
      left: 30,
      top: 40,
      width: 100,
      height: 50,
      depth: 0,
    })
  })

  /** 验证容器子节点坐标仅叠加一次容器内缩。 */
  it('容器的子节点落在内容区原点上，内缩只加一次', () => {
    const nodes = [
      node({
        id: 'box',
        moduleType: CONTAINER.type,
        x: 100,
        y: 100,
        w: 400,
        h: 200,
        configJson: { [CONTAINER_CONFIG_KEY]: { pad: PAD } },
      }),
      node({ id: 'kid', parentId: 'box', x: 5, y: 6 }),
    ]

    const kid = layoutFrames(nodes, getManifest).frames.find(
      (frame) => frame.id === 'kid',
    )

    expect(kid?.left).toBe(100 + PAD + 5)
    expect(kid?.top).toBe(100 + PAD + 6)
    expect(kid?.depth).toBe(1)
  })

  /** 验证子节点继承父节点的不可见状态。 */
  it('父节点不可见时子节点也算不可见', () => {
    const nodes = [
      node({ id: 'box', moduleType: CONTAINER.type, isVisible: false }),
      node({ id: 'kid', parentId: 'box' }),
    ]

    const kid = layoutFrames(nodes, getManifest).frames.find(
      (frame) => frame.id === 'kid',
    )

    expect(kid?.isVisible).toBe(false)
  })

  /** 验证同层按堆叠序与标识排序且父节点先于子节点。 */
  it('同层按 (zIndex, id) 定序，父在子前', () => {
    const nodes = [
      node({ id: 'b', zIndex: 1 }),
      node({ id: 'a', zIndex: 1 }),
      node({ id: 'box', moduleType: CONTAINER.type, zIndex: 0 }),
      node({ id: 'kid', parentId: 'box' }),
    ]

    expect(layoutFrames(nodes, getManifest).frames.map((f) => f.id)).toEqual([
      'box',
      'kid',
      'a',
      'b',
    ])
  })

  /** 验证父节点缺失的节点不进入绘制帧并单独上报标识。 */
  it('父节点不存在的节点不画，单独报出 id', () => {
    const nodes = [node({ id: 'a' }), node({ id: 'orphan', parentId: 'gone' })]
    const layout = layoutFrames(nodes, getManifest)

    expect(layout.frames.map((frame) => frame.id)).toEqual(['a'])
    expect([...layout.detachedIds]).toEqual(['orphan'])
  })

  /** 验证未提供清单解析器时子节点不应用容器内缩。 */
  it('不传清单解析器时一个容器都认不出来，子节点不再内缩', () => {
    const nodes = [
      node({
        id: 'box',
        moduleType: CONTAINER.type,
        configJson: { [CONTAINER_CONFIG_KEY]: { pad: PAD } },
      }),
      node({ id: 'kid', parentId: 'box', x: 5, y: 5 }),
    ]

    const kid = layoutFrames(nodes).frames.find((frame) => frame.id === 'kid')

    expect(kid?.left).toBe(5)
  })
})

/** 验证容器内容区尺寸计算规则。 */
describe('容器内容区尺寸', () => {
  /** 验证容器内容区扣除四边内缩尺寸。 */
  it('容器扣掉四边内缩', () => {
    const box = node({
      moduleType: CONTAINER.type,
      w: 400,
      h: 200,
      configJson: { [CONTAINER_CONFIG_KEY]: { pad: PAD } },
    })

    expect(contentSizeOf(box, CONTAINER)).toEqual({
      width: 400 - PAD * 2,
      height: 200 - PAD * 2,
    })
  })

  /** 验证非容器节点内容区尺寸与原尺寸一致。 */
  it('非容器不扣', () => {
    expect(contentSizeOf(node({ w: 120, h: 60 }), LEAF)).toEqual({
      width: 120,
      height: 60,
    })
  })
})
