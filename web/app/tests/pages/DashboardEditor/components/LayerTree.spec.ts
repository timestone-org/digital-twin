/**
 * @fileoverview 图层树组件的渲染、选中、行内操作、筛选、重命名、拖拽换父与锁定切换测试。
 */
import { describe, expect, it } from 'vitest'
import { mount } from '@vue/test-utils'
import type { DashboardNodePayload, ModuleManifest } from '@dt/contracts'

import { layoutFrames } from '@/features/dashboard/editorLayout'
import LayerTree from '@/pages/DashboardEditor/components/LayerTree.vue'

/**
 * 构造测试用模块清单。
 *
 * @param over 需要覆盖的清单字段。
 */
function manifest(over: Partial<ModuleManifest> = {}): ModuleManifest {
  return {
    type: 'demo',
    displayName: '演示模块',
    category: '演示',
    icon: 'building',
    defaultSize: { width: 10, height: 10 },
    configSchema: [],
    bindings: [],
    component: () => Promise.resolve({ default: {} }),
    ...over,
  }
}

const LEAF = manifest() // 普通叶子模块清单
const BOX = manifest({ type: 'box', displayName: '容器', isContainer: true }) // 容器模块清单

/**
 * 按模块类型查询测试清单。
 *
 * @param moduleType 模块类型标识。
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === 'demo') return LEAF
  if (moduleType === 'box') return BOX
  return undefined
}

/**
 * 构造测试用节点载荷。
 *
 * @param id 节点标识。
 * @param over 需要覆盖的节点字段。
 */
function node(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 10,
    h: 10,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
    ...over,
  }
}

/**
 * 挂载 LayerTree 测试组件。
 *
 * @param nodes 节点列表。
 * @param selectedIds 当前选中的节点标识列表。
 * @param design 可选画布设计尺寸。
 */
function mountTree(
  nodes: DashboardNodePayload[],
  selectedIds: readonly string[] = [],
  design?: { width: number; height: number },
) {
  return mount(LayerTree, {
    props: {
      frames: layoutFrames(nodes, getManifest).frames,
      nodes,
      selectedIds,
      getManifest,
      ...(design === undefined ? {} : { design }),
    },
  })
}

/**
 * 获取图层树中渲染的所有节点行元素。
 *
 * @param wrapper 组件挂载包装器。
 */
function rowsOf(wrapper: ReturnType<typeof mountTree>) {
  return wrapper.findAll('[data-test="layer-row"]')
}

/**
 * 按无障碍名称查找行内按钮。
 *
 * @param wrapper 组件挂载包装器。
 * @param label 按钮的 aria-label。
 */
function buttonBy(wrapper: ReturnType<typeof mountTree>, label: string) {
  return wrapper
    .findAll('button')
    .find((item) => item.attributes('aria-label') === label)
}

/**
 * 在元素上派发带 dataTransfer 的模拟拖拽事件。
 *
 * @param element 目标 DOM 元素。
 * @param type 事件类型名称。
 * @param extra 附加事件属性。
 */
function fireDrag(
  element: Element,
  type: string,
  extra: Record<string, unknown> = {},
): void {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const transfer = { setData: () => undefined, effectAllowed: '' }
  for (const [key, value] of Object.entries({
    dataTransfer: transfer,
    ...extra,
  })) {
    Object.defineProperty(event, key, { value, configurable: true })
  }
  element.dispatchEvent(event)
}

/**
 * 为图层行元素设置固定边界矩形以便计算拖拽落点。
 *
 * @param element 目标行元素。
 */
function stubRow(element: Element): void {
  Object.defineProperty(element, 'getBoundingClientRect', {
    value: () => ({ top: 0, height: 30 }),
    configurable: true,
  })
}

/** 验证图层树层级缩进、名称显示、选中态、隐藏态与折叠行为。 */
describe('渲染', () => {
  /** 验证顶层与子节点均按清单显示名渲染。 */
  it('顶层与子层都列出来，显示名取自清单', () => {
    const wrapper = mountTree([node('a'), node('kid', { parentId: 'a' })])

    expect(rowsOf(wrapper)).toHaveLength(2)
    expect(wrapper.text()).toContain('演示模块')
  })

  /** 验证未识别模块类型时回退显示原始类型名。 */
  it('认不出清单时退回模块类型，不留白', () => {
    const wrapper = mountTree([node('a', { moduleType: 'unknown-type' })])

    expect(wrapper.text()).toContain('unknown-type')
  })

  /** 验证自定义节点别名优先于清单显示名。 */
  it('用户改过的别名盖过清单显示名', () => {
    const wrapper = mountTree([
      node('a', { configJson: { __label: '左上角标题' } }),
    ])

    expect(wrapper.text()).toContain('左上角标题')
  })

  /** 验证子节点缩进量大于父节点。 */
  it('子层比父层多缩进一档', () => {
    const wrapper = mountTree([node('a'), node('kid', { parentId: 'a' })])
    const rows = rowsOf(wrapper)

    expect(rows[0]?.attributes('style')).toContain('6px')
    expect(rows[1]?.attributes('style')).toContain('18px')
  })

  /** 验证选中列表中的节点行应用选中样式。 */
  it('选中的那些行都挂上选中样式', () => {
    const wrapper = mountTree([node('a'), node('b', { zIndex: 1 })], ['a', 'b'])

    expect(rowsOf(wrapper)[0]?.classes()).toContain('dt-layer__row--on')
    expect(rowsOf(wrapper)[1]?.classes()).toContain('dt-layer__row--on')
  })

  /** 验证隐藏节点的子行同样应用变淡样式。 */
  it('祖先被隐藏的行整行变淡', () => {
    const wrapper = mountTree([
      node('a', { isVisible: false }),
      node('kid', { parentId: 'a' }),
    ])

    expect(rowsOf(wrapper)[1]?.classes()).toContain('dt-layer__row--dim')
  })

  /** 验证行内操作按钮均渲染对应图标。 */
  it('行内每个图标键都真的画出了图标', () => {
    const wrapper = mountTree([node('a')])
    const labels = ['定位到此节点', '在编辑画布隐藏节点', '删除节点']

    for (const label of labels) {
      expect(buttonBy(wrapper, label)?.find('.dt-icon').exists()).toBe(true)
    }
  })

  /** 验证折叠容器节点后隐藏其全部子孙节点。 */
  it('折叠一层后它的整棵子树都不再出现', async () => {
    const wrapper = mountTree([node('a'), node('kid', { parentId: 'a' })])

    await buttonBy(wrapper, '折叠子层')?.trigger('click')

    expect(rowsOf(wrapper)).toHaveLength(1)
    expect(buttonBy(wrapper, '展开子层')?.exists()).toBe(true)
  })
})

/** 验证行选中与行内定位、显隐、删除及样式契约。 */
describe('选中与行内动作', () => {
  /** 验证普通点击抛出非累积选择事件。 */
  it('点一行抛 select，不累积', async () => {
    const wrapper = mountTree([node('a')])

    await rowsOf(wrapper)[0]?.trigger('click')

    expect(wrapper.emitted('select')?.[0]).toEqual(['a', false])
  })

  /** 验证 Shift 点击抛出累积多选事件。 */
  it('Shift 点一行抛的是累积多选', async () => {
    const wrapper = mountTree([node('a')])

    await rowsOf(wrapper)[0]?.trigger('click', { shiftKey: true })

    expect(wrapper.emitted('select')?.[0]).toEqual(['a', true])
  })

  /** 验证点击隐藏图标抛出 toggleEditorVisible 事件。 */
  it('切设计态显隐只抛节点 id', async () => {
    const wrapper = mountTree([node('a')])

    await buttonBy(wrapper, '在编辑画布隐藏节点')?.trigger('click')

    expect(wrapper.emitted('toggleEditorVisible')?.[0]).toEqual(['a'])
  })

  /** 验证已隐藏节点的操作按钮文案切换为显示。 */
  it('已隐藏的节点给的是「显示」这一档', async () => {
    const wrapper = mountTree([node('a', { isVisible: false })])

    await buttonBy(wrapper, '在编辑画布显示节点')?.trigger('click')

    expect(wrapper.emitted('toggleEditorVisible')?.[0]).toEqual(['a'])
  })

  /** 验证点击删除抛出 remove 事件且不触发选中。 */
  it('删除抛 remove，且不顺带选中它', async () => {
    const wrapper = mountTree([node('a')])

    await buttonBy(wrapper, '删除节点')?.trigger('click')

    expect(wrapper.emitted('remove')?.[0]).toEqual(['a'])
    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证点击定位抛出 center 事件。 */
  it('居中抛 center', async () => {
    const wrapper = mountTree([node('a')])

    await buttonBy(wrapper, '定位到此节点')?.trigger('click')

    expect(wrapper.emitted('center')?.[0]).toEqual(['a'])
  })

  /** 验证点击定位与显隐按钮不冒泡触发行选中。 */
  it('定位与切显隐都不顺带选中那一行', async () => {
    const wrapper = mountTree([node('a')])

    await buttonBy(wrapper, '定位到此节点')?.trigger('click')
    await buttonBy(wrapper, '在编辑画布隐藏节点')?.trigger('click')

    expect(wrapper.emitted('select')).toBeUndefined()
  })

  /** 验证行内操作按钮使用统一尺寸幽灵样式及删除警示色。 */
  it('行内动作键走 DtButton 的 xs 幽灵档，删除键是 danger 色', () => {
    const wrapper = mountTree([node('a')])
    const labels = ['定位到此节点', '在编辑画布隐藏节点', '删除节点']

    for (const label of labels) {
      const button = buttonBy(wrapper, label)
      expect(button?.classes()).toContain('dt-btn--xs')
      expect(button?.classes()).toContain('dt-btn--ghost')
      expect(button?.classes()).toContain('dt-layer__act')
    }
    expect(buttonBy(wrapper, '删除节点')?.attributes('style')).toContain(
      '--state-danger',
    )
  })

  /** 验证已隐藏节点的显隐按钮保持常显并使用警示色。 */
  it('已隐藏的节点显隐键常显（--pinned）并转 warning 色', () => {
    const hidden = mountTree([node('a', { isVisible: false })])
    const shown = mountTree([node('a')])

    const pinned = buttonBy(hidden, '在编辑画布显示节点')
    expect(pinned?.classes()).toContain('dt-layer__act--pinned')
    expect(pinned?.attributes('style')).toContain('--state-warning')

    const resting = buttonBy(shown, '在编辑画布隐藏节点')
    expect(resting?.classes()).not.toContain('dt-layer__act--pinned')
    expect(resting?.attributes('style')).toContain('--text-secondary')
  })

  /** 验证图层行内不包含置顶与置底操作按钮。 */
  it('行里不再有置顶 / 置底键', () => {
    const wrapper = mountTree([node('a')])

    expect(buttonBy(wrapper, '置顶')).toBeUndefined()
    expect(buttonBy(wrapper, '置底')).toBeUndefined()
  })

  /** 验证别名与默认模块类型名的组合显示规则。 */
  it('未起别名时不重复显示原始英文模块类型，自定义别名时补本地化类型名', () => {
    const plain = mountTree([node('a')])
    expect(rowsOf(plain)[0]?.text()).toContain('演示模块')
    expect(plain.find('.dt-layer__type').exists()).toBe(false)

    const summarized = mountTree([node('a', { configJson: { label: 'K1' } })])
    expect(rowsOf(summarized)[0]?.text()).toContain('演示模块 · K1')
    expect(summarized.find('.dt-layer__type').exists()).toBe(false)

    const aliased = mountTree([
      node('a', { configJson: { __label: '北区总览' } }),
    ])
    expect(aliased.find('.dt-layer__type').text()).toBe('演示模块')
  })
})

/** 验证图层关键字搜索穿透折叠与空态展示。 */
describe('筛选图层', () => {
  /** 验证搜索关键字时穿透折叠状态匹配子节点并保留父级。 */
  it('输入关键字可穿透折叠态匹配子节点并保留父容器', async () => {
    const wrapper = mountTree([
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box', configJson: { label: '冷机开关' } }),
      node('other', { configJson: { __label: '背景图' } }),
    ])
    await buttonBy(wrapper, '折叠子层')?.trigger('click')
    expect(rowsOf(wrapper)).toHaveLength(2)

    await wrapper.get('[data-test="layer-search"]').setValue('冷机')

    expect(rowsOf(wrapper).map((row) => row.text())).toEqual([
      expect.stringContaining('容器'),
      expect.stringContaining('冷机开关'),
    ])
    expect(wrapper.find('[data-test="layer-root-drop"]').exists()).toBe(false)
  })

  /** 验证搜索无结果时显示空态提示。 */
  it('无匹配结果时显示空提示', async () => {
    const wrapper = mountTree([node('a')])

    await wrapper.get('[data-test="layer-search"]').setValue('根本没有')

    expect(wrapper.find('[data-test="layer-search-empty"]').exists()).toBe(true)
  })
})

/** 验证节点行内双击重命名、提交、取消与输入法组合保护。 */
describe('重命名', () => {
  /**
   * 挂载图层树并进入首个节点的行内重命名态。
   *
   * @param nodes 节点列表。
   */
  async function startRename(nodes: DashboardNodePayload[]) {
    const wrapper = mountTree(nodes)
    await wrapper.find('.dt-layer__name').trigger('dblclick')
    return {
      wrapper,
      input: wrapper.find('[data-test="layer-row"] .dt-input__el'),
    }
  }

  /** 验证双击进入编辑态后按回车提交新名称。 */
  it('双击名字进入行内改名，回车提交', async () => {
    const { wrapper, input } = await startRename([node('a')])

    await input.setValue('北区总览')
    await input.trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('rename')?.[0]).toEqual(['a', '北区总览'])
  })

  /** 验证重命名输入框失焦时提交新名称。 */
  it('失焦也算提交', async () => {
    const { wrapper, input } = await startRename([node('a')])

    await input.setValue('北区总览')
    await input.trigger('blur')

    expect(wrapper.emitted('rename')?.[0]).toEqual(['a', '北区总览'])
  })

  /** 验证输入法组合期间回车与失焦不提交重命名。 */
  it('输入法组合期的回车只是确认候选词，不提交', async () => {
    const { wrapper, input } = await startRename([node('a')])

    await input.setValue('bei')
    await input.trigger('compositionstart')
    await input.trigger('keydown', { key: 'Enter' })
    await input.trigger('blur')

    expect(wrapper.emitted('rename')).toBeUndefined()
  })

  /** 验证输入法组合结束后按回车正常提交新名称。 */
  it('组合结束后的回车才落地', async () => {
    const { wrapper, input } = await startRename([node('a')])

    await input.trigger('compositionstart')
    await input.trigger('compositionend')
    await input.setValue('北区')
    await input.trigger('keydown', { key: 'Enter' })

    expect(wrapper.emitted('rename')?.[0]).toEqual(['a', '北区'])
  })

  /** 验证按下 Esc 放弃重命名且不触发事件。 */
  it('Esc 放弃改名，一个字都不写回', async () => {
    const { wrapper, input } = await startRename([node('a')])

    await input.setValue('半路改的')
    await input.trigger('keydown', { key: 'Escape' })

    expect(wrapper.emitted('rename')).toBeUndefined()
    expect(wrapper.find('[data-test="layer-row"] .dt-input__el').exists()).toBe(
      false,
    )
  })
})

/** 验证图层拖拽排序、移入容器、禁止自环与画布根节点操作。 */
describe('拖拽换父与排序', () => {
  /** 验证拖至目标行上半部时将节点排在目标节点上方。 */
  it('拖到某行上半 = 盖住它', () => {
    const wrapper = mountTree([node('a'), node('b', { zIndex: 1 })])
    const rows = rowsOf(wrapper)
    const target = rows[0]?.element
    if (target === undefined) throw new Error('缺少目标行')
    stubRow(target)

    fireDrag(rows[1]?.element as Element, 'dragstart')
    fireDrag(target, 'drop', { clientY: 2 })

    expect(wrapper.emitted('move')?.[0]).toEqual(['a', null, 1])
  })

  /** 验证拖至目标行下半部时将节点排在目标节点下方。 */
  it('拖到某行下半 = 被它压住', () => {
    const wrapper = mountTree([node('a'), node('b', { zIndex: 1 })])
    const rows = rowsOf(wrapper)
    const target = rows[0]?.element
    if (target === undefined) throw new Error('缺少目标行')
    stubRow(target)

    fireDrag(rows[1]?.element as Element, 'dragstart')
    fireDrag(target, 'drop', { clientY: 28 })

    expect(wrapper.emitted('move')?.[0]).toEqual(['a', null, 0])
  })

  /** 验证拖至容器行中部时将节点移入容器。 */
  it('拖到容器行中部 = 放进容器', () => {
    const wrapper = mountTree([
      node('box', { moduleType: 'box', zIndex: 1 }),
      node('a'),
    ])
    const rows = rowsOf(wrapper)
    const target = rows[0]?.element
    if (target === undefined) throw new Error('缺少目标行')
    stubRow(target)

    fireDrag(rows[1]?.element as Element, 'dragstart')
    fireDrag(target, 'drop', { clientY: 15 })

    expect(wrapper.emitted('move')?.[0]).toEqual(['a', 'box'])
  })

  /** 验证禁止将节点拖入自身子树。 */
  it('不许拖进自己的子树', () => {
    const wrapper = mountTree([
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box' }),
    ])
    const rows = rowsOf(wrapper)
    const target = rows[1]?.element
    if (target === undefined) throw new Error('缺少目标行')
    stubRow(target)

    fireDrag(rows[0]?.element as Element, 'dragstart')
    fireDrag(target, 'dragover', { clientY: 2 })
    fireDrag(target, 'drop', { clientY: 2 })

    expect(wrapper.emitted('move')).toBeUndefined()
  })

  /** 验证拖至底部落区时将子节点移至顶层。 */
  it('拖到底部落区 = 移出容器回到顶层', () => {
    const wrapper = mountTree([
      node('box', { moduleType: 'box' }),
      node('kid', { parentId: 'box' }),
    ])

    fireDrag(rowsOf(wrapper)[1]?.element as Element, 'dragstart')
    fireDrag(wrapper.find('[data-test="layer-root-drop"]').element, 'drop')

    expect(wrapper.emitted('move')?.[0]).toEqual(['kid', null])
  })

  /** 验证置顶画布根节点的高亮、点击选中与拖出容器交互。 */
  it('置顶画布根节点在未选节点时高亮、点击选中画布，且支持拖入子节点移出容器', async () => {
    const selectedCanvas = mountTree([node('a')], [], {
      width: 1920,
      height: 1080,
    })
    const canvasRow = selectedCanvas.get('[data-test="layer-canvas-row"]')
    expect(canvasRow.classes()).toContain('dt-layer__row--on')
    expect(canvasRow.text()).toContain('1920×1080')

    const withChild = mountTree(
      [node('box', { moduleType: 'box' }), node('kid', { parentId: 'box' })],
      ['kid'],
    )
    const row = withChild.get('[data-test="layer-canvas-row"]')
    expect(row.classes()).not.toContain('dt-layer__row--on')

    await row.trigger('click')
    expect(withChild.emitted('select')?.[0]).toEqual([null, false])

    fireDrag(rowsOf(withChild)[1]?.element as Element, 'dragstart')
    fireDrag(row.element, 'dragover')
    fireDrag(row.element, 'dragleave')
    fireDrag(row.element, 'dragover')
    fireDrag(row.element, 'drop')
    expect(withChild.emitted('move')?.[0]).toEqual(['kid', null])

    await withChild.get('[data-test="layer-search"]').setValue('画布')
    expect(withChild.find('[data-test="layer-canvas-row"]').exists()).toBe(true)
    expect(withChild.find('[data-test="layer-search-empty"]').exists()).toBe(
      false,
    )
  })
})

/** 验证图层锁定按钮的常显状态与切换事件。 */
describe('锁定切换', () => {
  /** 验证锁定操作事件派发以及锁定容器后代的锁定态按钮常显。 */
  it('点击锁图标抛出 toggleLock，已锁定节点与锁定容器后代常显锁态按钮', async () => {
    const wrapper = mountTree([
      node('box', { moduleType: 'box', configJson: { __locked: true } }),
      node('kid', { parentId: 'box' }),
      node('free', { zIndex: 1 }),
    ])

    const lockBtns = wrapper.findAll('[data-test="layer-lock-btn"]')
    expect(lockBtns).toHaveLength(3)
    expect(lockBtns[0]?.classes()).not.toContain('dt-layer__act--pinned')
    expect(lockBtns[1]?.classes()).toContain('dt-layer__act--pinned')
    expect(lockBtns[2]?.classes()).toContain('dt-layer__act--pinned')

    await lockBtns[0]?.trigger('click')
    expect(wrapper.emitted('toggleLock')?.[0]).toEqual(['free'])
  })
})
