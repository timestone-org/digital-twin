/** @fileoverview 验证节点树定位、不可见节点剔除、入场错峰接力、容器子层坐标系及递归深度上限。 */
import type { DashboardNodePayload } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'

import NodeTree from '../src/NodeTree.vue'
import type { DesignSize } from '../src/dashboardGeometry'
import { buildNodeTree, type RuntimeNode } from '../src/nodeTree'
import {
  asAsyncModule,
  fakeCatalog,
  fakeManifest,
  fakeModuleComponent,
  fakeNode,
} from '../src/testing/fixtures'

/** 支持标题条开关与默认插槽的容器测试清单。 */
const shell = fakeManifest({
  type: 'shell',
  isContainer: true,
  configSchema: [
    { key: 'showTitle', label: '显示标题条', type: 'boolean', default: false },
  ],
  component: () =>
    asAsyncModule(fakeModuleComponent({ mark: 'shell', hasSlot: true })),
})

/** 没有标题条开关的容器壳：页头页脚就是这一类。 */
const barless = fakeManifest({
  type: 'barless',
  isContainer: true,
  component: () =>
    asAsyncModule(fakeModuleComponent({ mark: 'barless', hasSlot: true })),
})

/** 组件会渲染插槽，但清单没声明自己是容器——运行时因此不该给它子节点。 */
const slotLeaf = fakeManifest({
  type: 'slot-leaf',
  component: () =>
    asAsyncModule(fakeModuleComponent({ mark: 'shell', hasSlot: true })),
})

const leaf = fakeManifest({ type: 'leaf' })

const catalog = fakeCatalog([shell, barless, slotLeaf, leaf])

const STAGE: DesignSize = { width: 1920, height: 1080 } // 默认测试画布尺寸

/**
 * 将节点载荷列表构建为根节点树。
 * @param nodes 节点载荷列表
 */
function toRoots(
  nodes: readonly DashboardNodePayload[],
): readonly RuntimeNode[] {
  return buildNodeTree(nodes, catalog).roots
}

/**
 * 挂载测试用节点树组件。
 * @param nodes 根节点列表
 * @param design 画布设计尺寸
 */
function mountTree(nodes: readonly RuntimeNode[], design: DesignSize = STAGE) {
  return mount(NodeTree, { props: { nodes, design, getManifest: catalog } })
}

/** 验证单层节点定位与可见性渲染规则。 */
describe('一层的定位', () => {
  /** 验证层容器尺寸与画布设计尺寸一致。 */
  it('本层坐标系尺寸就是这一层的画布大小', () => {
    const wrapper = mountTree(
      toRoots([fakeNode({ id: 'a', moduleType: 'leaf' })]),
    )

    expect(wrapper.get('.dt-node-layer').attributes('style')).toContain(
      'width: 1920px',
    )
  })

  /** 验证节点样式保留亚像素坐标与层级信息。 */
  it('节点按设计像素恒等定位，亚像素照原样落进 style', () => {
    const wrapper = mountTree(
      toRoots([
        fakeNode({
          id: 'a',
          moduleType: 'leaf',
          x: 10.5,
          y: 20,
          w: 100,
          h: 50,
          zIndex: 3,
        }),
      ]),
    )
    const style = wrapper.get('.dt-node').attributes('style') ?? ''

    expect(style).toContain('left: 10.5px')
    expect(style).toContain('top: 20px')
    expect(style).toContain('width: 100px')
    expect(style).toContain('z-index: 3')
  })

  /** 验证入场错峰延迟按视觉顺序而非渲染顺序递增。 */
  it('入场延迟按视觉序错峰：版面靠上的格子先出现，与渲染序无关', () => {
    const wrapper = mountTree(
      toRoots([
        fakeNode({ id: 'lower', moduleType: 'leaf', y: 400, zIndex: 1 }),
        fakeNode({ id: 'upper', moduleType: 'leaf', y: 0, zIndex: 9 }),
      ]),
    )
    const styles = wrapper
      .findAll('.dt-node')
      .map((node) => node.attributes('style') ?? '')

    expect(styles[0]).toContain('--dt-node-enter-delay: 45ms')
    expect(styles[1]).toContain('--dt-node-enter-delay: 0ms')
  })

  /** 验证容器子节点入场延迟在父节点基础上接力递增。 */
  it('容器子层的入场延迟拿父格接力，不与顶层从零齐跑', async () => {
    const wrapper = mountTree(
      toRoots([
        fakeNode({ id: 'top', moduleType: 'leaf', y: 0 }),
        fakeNode({
          id: 'box',
          moduleType: 'shell',
          y: 100,
          w: 400,
          h: 300,
          configJson: { showTitle: true },
        }),
        fakeNode({ id: 'kid', moduleType: 'leaf', parentId: 'box' }),
      ]),
    )
    await flushPromises()
    const kidStyle = wrapper.get('.shell .dt-node').attributes('style') ?? ''

    expect(kidStyle).toContain('--dt-node-enter-delay: 90ms')
  })

  /** 验证不可见节点不会被挂载渲染。 */
  it('不可见的节点根本不挂载，它的模块一次都没跑起来', async () => {
    const wrapper = mountTree(
      toRoots([
        fakeNode({ id: 'a', moduleType: 'leaf' }),
        fakeNode({ id: 'b', moduleType: 'leaf', isVisible: false }),
      ]),
    )
    await flushPromises()

    expect(wrapper.findAll('.dt-node')).toHaveLength(1)
    expect(wrapper.findAll('.fake-module')).toHaveLength(1)
  })
})

/** 验证容器子层挂载、坐标系计算与深度上限。 */
describe('容器的子层', () => {
  const container = fakeNode({
    id: 'root',
    moduleType: 'shell',
    w: 400,
    h: 300,
    configJson: { showTitle: true, __container: { pad: 10 } },
  })

  /** 验证子层渲染于容器默认插槽并使用内容区尺寸。 */
  it('子层渲染进容器组件的默认插槽，坐标系正好是内容区', async () => {
    const wrapper = mountTree(
      toRoots([
        container,
        fakeNode({
          id: 'kid',
          moduleType: 'leaf',
          parentId: 'root',
          x: 0,
          y: 0,
          w: 380,
          h: 252,
        }),
      ]),
    )
    await flushPromises()
    const childLayer = wrapper.get('.shell .dt-node-layer')

    expect(childLayer.attributes('style')).toContain('width: 380px')
    expect(childLayer.attributes('style')).toContain('height: 252px')
  })

  /** 验证未声明标题条开关的容器忽略遗留标题配置。 */
  it('壳里没有标题条开关时，遗留的 showTitle 不给子层留那 28px', async () => {
    const wrapper = mountTree(
      toRoots([
        fakeNode({
          id: 'root',
          moduleType: 'barless',
          w: 400,
          h: 300,
          configJson: { showTitle: true, __container: { pad: 10 } },
        }),
        fakeNode({
          id: 'kid',
          moduleType: 'leaf',
          parentId: 'root',
          x: 0,
          y: 0,
          w: 380,
          h: 280,
        }),
      ]),
    )
    await flushPromises()

    expect(
      wrapper.get('.barless .dt-node-layer').attributes('style'),
    ).toContain('height: 280px')
  })

  /** 验证子节点坐标相对内容区原点不再重复叠加内缩。 */
  it('子节点坐标相对内容区原点，内缩不许再加一次', async () => {
    const wrapper = mountTree(
      toRoots([
        container,
        fakeNode({
          id: 'kid',
          moduleType: 'leaf',
          parentId: 'root',
          x: 0,
          y: 0,
          w: 380,
          h: 252,
        }),
      ]),
    )
    await flushPromises()
    const style = wrapper.get('.shell .dt-node').attributes('style') ?? ''

    expect(style).toContain('left: 0px')
    expect(style).toContain('top: 0px')
    expect(style).toContain('width: 380px')
  })

  /** 验证未声明容器能力的模块不接收子节点渲染。 */
  it('清单没声明是容器的模块拿不到子节点，哪怕它的组件画了插槽', async () => {
    const wrapper = mountTree(
      toRoots([
        fakeNode({ id: 'root', moduleType: 'slot-leaf', w: 400, h: 300 }),
        fakeNode({ id: 'kid', moduleType: 'leaf', parentId: 'root' }),
      ]),
    )
    await flushPromises()

    expect(wrapper.find('.shell .dt-node-layer').exists()).toBe(false)
  })

  /** 验证嵌套层数达到上限后停止继续递归渲染。 */
  it('递归到深度上限就停，异常深的树不会一路挂到底', async () => {
    const chain = Array.from({ length: 30 }, (_, index) =>
      fakeNode({
        id: `n${index}`,
        moduleType: 'shell',
        parentId: index === 0 ? null : `n${index - 1}`,
        w: 400,
        h: 300,
      }),
    )
    const wrapper = mountTree(toRoots(chain))
    for (let round = 0; round < 40; round += 1) await flushPromises()

    expect(wrapper.findAll('.dt-node')).toHaveLength(25)
  })
})
