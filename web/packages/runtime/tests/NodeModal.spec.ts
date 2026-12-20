/** @fileoverview 验证节点弹窗的子树重根、显隐与关闭交互、外观透传、焦点管理及尺寸约束契约。 */
import { describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { h, type FunctionalComponent } from 'vue'
import type { DashboardNodeView, ModuleManifest } from '@dt/contracts'

import NodeModal from '../src/NodeModal.vue'
import NodeTree from '../src/NodeTree.vue'
import { buildModalSubtree } from '../src/nodeTree'

/**
 * 测试用容器桩组件。
 * @param _props 未使用组件属性
 */
const BoxStub: FunctionalComponent = (_props, { slots }) =>
  h('div', { class: 'stub-box' }, slots.default?.())

/** 测试用文本桩组件。 */
const TextStub: FunctionalComponent = () => h('p', '弹窗内容')

// 测试用容器模块清单
const BOX: ModuleManifest = {
  type: 'box',
  displayName: '容器',
  category: '布局',
  defaultSize: { width: 400, height: 300 },
  configSchema: [],
  bindings: [],
  isContainer: true,
  component: () => Promise.resolve({ default: BoxStub }),
}
// 测试用文本模块清单
const TEXT: ModuleManifest = {
  type: 'text',
  displayName: '文本',
  category: '装饰',
  defaultSize: { width: 100, height: 40 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: TextStub }),
}

/**
 * 按类型查找测试用模块清单。
 * @param type 模块类型标识
 */
const getManifest = (type: string): ModuleManifest | undefined =>
  type === 'box' ? BOX : type === 'text' ? TEXT : undefined

/**
 * 构造测试用画布节点视图。
 * @param id 节点标识
 * @param parentId 父节点标识
 * @param over 字段覆盖项
 */
function node(
  id: string,
  parentId: string | null,
  over: Partial<DashboardNodeView> = {},
): DashboardNodeView {
  return {
    id,
    parentId,
    clientKey: null,
    moduleType: 'text',
    x: 100,
    y: 120,
    w: 300,
    h: 200,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    bindings: [],
    ...over,
  }
}

// 测试用节点列表
const NODES: DashboardNodeView[] = [
  node('root', null, { moduleType: 'box', isVisible: false }),
  node('child', 'root'),
  node('outside', null, { zIndex: 1 }),
]

/** 验证弹窗子树重根构建逻辑。 */
describe('子树重根', () => {
  /** 验证根节点归零且强制可见并仅保留其子树节点。 */
  it('根搬到 (0,0)、强制可见，屏上其余节点不进子树', () => {
    const roots = buildModalSubtree(NODES, 'root', getManifest)

    expect(roots).toHaveLength(1)
    const root = roots[0]
    expect(root?.box).toEqual({ x: 0, y: 0, w: 300, h: 200 })
    expect(root?.isVisible).toBe(true)
    expect(root?.children.map((child) => child.id)).toEqual(['child'])
  })

  /** 验证指定根节点不存在时返回空数组。 */
  it('找不到根时给空数组', () => {
    expect(buildModalSubtree(NODES, 'ghost', getManifest)).toEqual([])
  })
})

/** 验证节点弹窗组件的渲染与交互行为。 */
describe('弹窗行为', () => {
  /**
   * 挂载测试用节点弹窗组件。
   * @param title 可选弹窗标题
   */
  function mountModal(title?: string) {
    return mount(NodeModal, {
      props: {
        nodes: NODES,
        rootId: 'root',
        design: { width: 1920, height: 1080 },
        getManifest,
        ...(title === undefined ? {} : { title }),
      },
      attachTo: document.body,
    })
  }

  /** 验证传入标题时展示标题栏并关联无障碍标签。 */
  it('带标题时渲染标题栏并挂上 aria-labelledby', () => {
    const wrapper = mountModal('设备详情')

    expect(wrapper.text()).toContain('设备详情')
    const dialog = wrapper.get('[role="dialog"]')
    expect(dialog.attributes('aria-labelledby')).toBeTruthy()
    wrapper.unmount()
  })

  /** 验证未传标题时隐藏标题栏并使用默认无障碍标签。 */
  it('无标题时不渲染标题栏，用兜底 aria-label', () => {
    const wrapper = mountModal()

    expect(wrapper.find('.dt-node-modal__head').exists()).toBe(false)
    expect(wrapper.get('[role="dialog"]').attributes('aria-label')).toBe('详情')
    wrapper.unmount()
  })

  /** 验证关闭按钮正确渲染矢量图标。 */
  it('关闭键真的画出了图标，不是一颗空按钮', () => {
    const wrapper = mountModal()

    expect(wrapper.get('.dt-node-modal__close').find('svg').exists()).toBe(true)
    wrapper.unmount()
  })

  /** 验证 Escape 与关闭按钮触发关闭事件而点击遮罩不触发。 */
  it('Esc 与关闭键都抛 close；点遮罩不关', async () => {
    const wrapper = mountModal('x')

    await wrapper.get('.dt-node-modal__backdrop').trigger('click')
    expect(wrapper.emitted('close')).toBeUndefined()

    await wrapper.get('[role="dialog"]').trigger('keydown', { key: 'Escape' })
    await wrapper.get('.dt-node-modal__close').trigger('click')
    expect(wrapper.emitted('close')).toHaveLength(2)
    wrapper.unmount()
  })

  /** 验证按下遮罩会阻止默认聚焦行为。 */
  it('⚠ 按住遮罩不夺走焦点：焦点掉到 body 后 Esc 与 Tab 圈养都收不到键', () => {
    const wrapper = mountModal()
    const press = new MouseEvent('mousedown', {
      bubbles: true,
      cancelable: true,
    })
    wrapper.get('.dt-node-modal__backdrop').element.dispatchEvent(press)
    expect(press.defaultPrevented).toBe(true)
    wrapper.unmount()
  })

  /** 验证大屏级卡片外观配置原样透传给内部节点树。 */
  it('大屏级卡片外观缺省原样透传给弹窗里的 NodeTree', () => {
    const chrome = { titleColor: '#123456', corners: false }
    const wrapper = mount(NodeModal, {
      props: {
        nodes: NODES,
        rootId: 'root',
        design: { width: 1920, height: 1080 },
        getManifest,
        cardChrome: chrome,
      },
    })

    expect(wrapper.getComponent(NodeTree).props('cardChrome')).toEqual(chrome)
    wrapper.unmount()
  })

  /** 验证未提供卡片外观配置时内部节点树接收 undefined。 */
  it('不传外观缺省时 NodeTree 拿到 undefined，走平台默认', () => {
    const wrapper = mountModal()

    expect(wrapper.getComponent(NodeTree).props('cardChrome')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证弹窗挂载聚焦面板且卸载时将焦点归还触发元素。 */
  it('挂载后初始焦点落在面板上，关掉后归还触发元素', async () => {
    const trigger = document.createElement('button')
    document.body.append(trigger)
    trigger.focus()

    const wrapper = mountModal('x')
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        wrapper.get('.dt-node-modal__panel').element,
      ),
    )

    wrapper.unmount()
    expect(document.activeElement).toBe(trigger)
    trigger.remove()
  })

  /** 验证 Tab 键焦点在弹窗内部循环不外溢。 */
  it('Tab 走到最后一个可聚焦元素后折返，键盘出不了弹窗', async () => {
    const wrapper = mountModal('x')
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(
        wrapper.get('.dt-node-modal__panel').element,
      ),
    )
    const close = wrapper.get('.dt-node-modal__close').element as HTMLElement
    close.focus()

    await wrapper.get('[role="dialog"]').trigger('keydown', { key: 'Tab' })

    expect(document.activeElement).toBe(close)
    wrapper.unmount()
  })

  /** 验证弹窗内容区尺寸按根节点取值并受舞台边界钳制。 */
  it('内容区尺寸 = 根节点宽高，超大时钳进舞台', () => {
    const wrapper = mountModal()
    const body = wrapper.get('.dt-node-modal__body')
    expect(body.attributes('style')).toContain('width: 300px')
    wrapper.unmount()

    const huge = mount(NodeModal, {
      props: {
        nodes: [node('big', null, { w: 5000, h: 4000 })],
        rootId: 'big',
        design: { width: 1920, height: 1080 },
        getManifest,
      },
    })
    const bigBody = huge.get('.dt-node-modal__body')
    expect(bigBody.attributes('style')).toContain('width: 1824px')
    huge.unmount()
  })

  /** 验证内容区被钳制时启用滚动而未超出时隐藏溢出。 */
  it('钳小了就滚动，被裁掉的那部分仍够得着', () => {
    const tall = mount(NodeModal, {
      props: {
        nodes: [node('tall', null, { w: 600, h: 2000 })],
        rootId: 'tall',
        design: { width: 1920, height: 1080 },
        getManifest,
      },
    })
    const style = tall.get('.dt-node-modal__body').attributes('style')
    expect(style).toContain('height: 984px')
    expect(style).toContain('overflow: auto')
    tall.unmount()

    const fits = mountModal()
    expect(fits.get('.dt-node-modal__body').attributes('style')).toContain(
      'overflow: hidden',
    )
    fits.unmount()
  })
})
