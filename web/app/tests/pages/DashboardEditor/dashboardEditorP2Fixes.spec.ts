/**
 * @fileoverview 验证大屏编辑器后台页签的空格键释放、图层树拖拽校验与清理、
 * AI 绑定写删的连续性约束以及编辑器快照的限幅与标签截断行为。
 */
import type {
  AssistantToolCall,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { KeepAlive, computed, defineComponent, h, provide, ref } from 'vue'

import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import { layoutFrames } from '@/features/dashboard/editorLayout'
import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import LayerTree from '@/pages/DashboardEditor/components/LayerTree.vue'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/aiSurface'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { useCanvasViewport } from '@/pages/DashboardEditor/scripts/useCanvasViewport'

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

// 标量绑定测试模块清单
const WIND_MANIFEST: ModuleManifest = {
  type: 'wind-compass',
  displayName: '风向罗盘',
  category: '工业',
  icon: 'compass',
  defaultSize: { width: 200, height: 200 },
  configSchema: [],
  bindings: [
    { key: 'direction', label: '风向', dataType: 'number' },
    { key: 'speed', label: '风速', dataType: 'number' },
  ],
  component: () => Promise.resolve({ default: {} }),
}

// 非固定数组绑定测试模块清单
const FEED_MANIFEST: ModuleManifest = {
  type: 'info-feed',
  displayName: '信息流',
  category: '信息',
  icon: 'list',
  defaultSize: { width: 300, height: 200 },
  configSchema: [],
  bindings: [
    {
      key: 'feedValues',
      label: '条目',
      dataType: 'string',
      isArray: true,
      arrayFields: [
        { key: 'level', label: '级别', dataType: 'string' },
        { key: 'text', label: '内容', dataType: 'string' },
      ],
    },
  ],
  component: () => Promise.resolve({ default: {} }),
}

// 实体固定数组绑定测试模块清单
const PINNED_MANIFEST: ModuleManifest = {
  type: 'pinned-card',
  displayName: '固定槽卡',
  category: '数据',
  icon: 'card',
  defaultSize: { width: 200, height: 120 },
  configSchema: [],
  bindings: [
    {
      key: 'items',
      label: '条目',
      dataType: 'number',
      isArray: true,
      isEntityPinned: true,
      arrayFields: [{ key: 'value', label: '值', dataType: 'number' }],
    },
  ],
  bindingRowCounts: () => ({ items: 1 }),
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 根据模块类型查找测试清单。
 * @param moduleType 模块类型标识
 */
function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === 'wind-compass') return WIND_MANIFEST
  if (moduleType === 'info-feed') return FEED_MANIFEST
  if (moduleType === 'pinned-card') return PINNED_MANIFEST
  return undefined
}

/**
 * 构造测试用大屏节点。
 * @param id 节点标识
 * @param over 需要覆盖的节点字段
 */
function makeNode(
  id: string,
  over: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'wind-compass',
    x: 10,
    y: 20,
    w: 200,
    h: 120,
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
 * 向目标元素派发携带拖拽数据的模拟事件。
 * @param element 目标元素
 * @param type 事件类型
 * @param extra 附加事件属性
 */
function fireDrag(
  element: Element,
  type: string,
  extra: Record<string, unknown> = {},
): Event {
  const event = new Event(type, { bubbles: true, cancelable: true })
  const transfer = {
    setData: () => undefined,
    effectAllowed: '',
    types: ['application/x-dt-layer-node'],
  }
  for (const [key, value] of Object.entries({
    dataTransfer: transfer,
    ...extra,
  })) {
    Object.defineProperty(event, key, { value, configurable: true })
  }
  element.dispatchEvent(event)
  return event
}

/** 验证后台缓存页签不拦截全局空格键。 */
describe('BUG-289: DashboardEditor 后台 KeepAlive 页签不拦截全局空格键', () => {
  /** 验证页签失活或停用时释放平移态且放行空格事件。 */
  it('页签失活时立即释放平移态，且不再对 Space keydown/keyup 调用 preventDefault', async () => {
    const active = ref(true)
    const show = ref(true)
    let viewportApi!: ReturnType<typeof useCanvasViewport>

    const Inner = defineComponent({
      /** 初始化视口控制器并绑定容器引用。 */
      setup() {
        viewportApi = useCanvasViewport({
          design: () => ({ width: 1920, height: 1080 }),
          zoom: () => null,
          onZoom: () => undefined,
        })
        return () => h('div', { ref: viewportApi.viewportRef })
      },
    })

    const Host = defineComponent({
      /** 提供工作区上下文并托管缓存组件。 */
      setup() {
        provide(WORKSPACE_PAGE_KEY, {
          key: 'dash-1',
          active,
          cached: true,
        })
        return () => h(KeepAlive, null, () => (show.value ? h(Inner) : null))
      },
    })

    const wrapper = mount(Host, { attachTo: document.body })
    await flushPromises()

    const downActive = new KeyboardEvent('keydown', {
      code: 'Space',
      cancelable: true,
    })
    window.dispatchEvent(downActive)
    expect(downActive.defaultPrevented).toBe(true)
    expect(viewportApi.isPanMode.value).toBe(true)

    active.value = false
    await flushPromises()
    expect(viewportApi.isPanMode.value).toBe(false)

    const upInactive = new KeyboardEvent('keyup', {
      code: 'Space',
      cancelable: true,
    })
    window.dispatchEvent(upInactive)
    expect(upInactive.defaultPrevented).toBe(false)

    const downInactive = new KeyboardEvent('keydown', {
      code: 'Space',
      cancelable: true,
    })
    window.dispatchEvent(downInactive)
    expect(downInactive.defaultPrevented).toBe(false)
    expect(viewportApi.isPanMode.value).toBe(false)

    active.value = true
    await flushPromises()
    window.dispatchEvent(
      new KeyboardEvent('keydown', { code: 'Space', cancelable: true }),
    )
    expect(viewportApi.isPanMode.value).toBe(true)

    show.value = false
    await flushPromises()
    expect(viewportApi.isPanMode.value).toBe(false)

    wrapper.unmount()
  })
})

/** 验证图层树拖拽状态清理与来源类型校验。 */
describe('BUG-291: LayerTree 拖拽清理与 MIME 守卫', () => {
  /**
   * 挂载图层树测试组件。
   * @param nodes 节点列表
   */
  function mountTree(nodes: DashboardNodePayload[]) {
    return mount(LayerTree, {
      props: {
        frames: layoutFrames(nodes, getManifest).frames,
        nodes,
        selectedIds: [],
        getManifest,
      },
    })
  }

  /** 验证拖拽离开与结束时清理提示并忽略无关来源的拖拽。 */
  it('dragleave（移出该行）与 dragend 清理落点提示，且外部无关拖拽被忽略不触发 move', async () => {
    const nodes = [
      makeNode('layer-a', { zIndex: 1 }),
      makeNode('layer-b', { zIndex: 0 }),
    ]
    const wrapper = mountTree(nodes)
    const rows = wrapper.findAll('[data-test="layer-row"]')
    const rowA = rows[0]?.element
    const rowB = rows[1]?.element
    if (rowA === undefined || rowB === undefined) throw new Error('缺少图层行')
    Object.defineProperty(rowA, 'getBoundingClientRect', {
      value: () => ({ top: 0, height: 30 }),
      configurable: true,
    })

    fireDrag(rowB, 'dragstart')
    const validOver = fireDrag(rowA, 'dragover', { clientY: 2 })
    await flushPromises()
    expect(validOver.defaultPrevented).toBe(true)
    expect(rows[0]?.classes()).toContain('dt-layer__row--before')

    const childSpan = rowA.querySelector('.dt-layer__name')
    fireDrag(rowA, 'dragleave', { relatedTarget: childSpan })
    await flushPromises()
    expect(rows[0]?.classes()).toContain('dt-layer__row--before')

    fireDrag(rowA, 'dragleave', { relatedTarget: null })
    await flushPromises()
    expect(rows[0]?.classes()).not.toContain('dt-layer__row--before')

    fireDrag(rowA, 'dragover', { clientY: 2 })
    await flushPromises()
    expect(rows[0]?.classes()).toContain('dt-layer__row--before')
    fireDrag(rowB, 'dragend')
    await flushPromises()
    expect(rows[0]?.classes()).not.toContain('dt-layer__row--before')

    fireDrag(rowA, 'drop', { clientY: 2 })
    expect(wrapper.emitted('move')).toBeUndefined()

    fireDrag(rowB, 'dragstart')
    const externalTransfer = { types: ['text/plain'] }
    const extRowOver = fireDrag(rowA, 'dragover', {
      clientY: 2,
      dataTransfer: externalTransfer,
    })
    expect(extRowOver.defaultPrevented).toBe(false)
    fireDrag(rowA, 'drop', { clientY: 2, dataTransfer: externalTransfer })

    const canvasRow = wrapper.get('[data-test="layer-canvas-row"]').element
    const extCanvasOver = fireDrag(canvasRow, 'dragover', {
      dataTransfer: externalTransfer,
    })
    expect(extCanvasOver.defaultPrevented).toBe(false)
    fireDrag(canvasRow, 'drop', { dataTransfer: externalTransfer })

    const rootDrop = wrapper.get('[data-test="layer-root-drop"]').element
    const extRootOver = fireDrag(rootDrop, 'dragover', {
      dataTransfer: externalTransfer,
    })
    expect(extRootOver.defaultPrevented).toBe(false)
    fireDrag(rootDrop, 'drop', { dataTransfer: externalTransfer })

    expect(wrapper.emitted('move')).toBeUndefined()

    const validRootOver = fireDrag(rootDrop, 'dragover')
    expect(validRootOver.defaultPrevented).toBe(true)
    fireDrag(rootDrop, 'drop')
    expect(wrapper.emitted('move')?.[0]).toEqual(['layer-b', null])

    wrapper.unmount()
  })
})

/** 验证编辑器 AI 绑定槽位校验与快照限幅行为。 */
describe('BUG-309 & BUG-311: DashboardEditor AI 绑点严格校验与快照限幅', () => {
  /**
   * 挂载并初始化编辑器及其 AI 操作面。
   * @param initialNodes 初始节点列表
   */
  function setupSurface(initialNodes: DashboardNodePayload[]) {
    let editor!: DashboardEditor
    let surface!: ReturnType<typeof createEditorSurface>
    const Host = defineComponent({
      /** 初始化编辑器状态及关联操作接口。 */
      setup() {
        editor = useDashboardEditor(getManifest)
        editor.reset(initialNodes)
        surface = createEditorSurface({
          editor,
          actions: createEditorActions({
            editor,
            dashboardId: () => 'd1',
            getManifest,
            design: () => ({ width: 1920, height: 1080 }),
          }),
          arrange: createArrangeActions({
            editor,
            getManifest,
            design: () => ({ width: 1920, height: 1080 }),
            steps: () => ({ x: 8, y: 8 }),
            dashboardId: () => 'd1',
            chrome: {
              rules: computed(() => []),
              setInteractions: vi.fn(),
              setSnap: vi.fn(),
              setGrid: vi.fn(),
            },
            notify: vi.fn(),
          }),
          chrome: {
            card: computed(() => ({})),
            rules: computed(() => []),
            setCard: vi.fn(),
            setInteractions: vi.fn(),
          },
          stageEl: () => null,
          readSample: () => undefined,
          save: () => Promise.resolve({ isSaved: true, message: null }),
          savedVersion: () => 1,
          getManifest,
        })
        return () => h('div')
      },
    })
    const wrapper = mount(Host)
    return { editor, surface, wrapper }
  }

  /**
   * 构造工具调用参数对象。
   * @param name 工具名称
   * @param args 调用参数
   */
  function call(
    name: string,
    args: Record<string, unknown>,
  ): AssistantToolCall {
    return { call_id: 'c1', name, arguments: args }
  }

  /** 验证标量槽与数组槽绑定写入校验及删空重排撤销行为。 */
  it('拒绝标量槽带下标及非法子槽，阻止非固定数组槽跳号写入并在删空前序行时自动紧凑重排', async () => {
    const { editor, surface, wrapper } = setupSurface([
      makeNode('w1', { moduleType: 'wind-compass' }),
      makeNode('f1', { moduleType: 'info-feed' }),
      makeNode('p1', { moduleType: 'pinned-card' }),
    ])

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'w1',
          field_key: 'speed[0]',
          source_kind: 'static',
          value: 3.6,
        }),
      ),
    ).rejects.toThrow('没有声明过的绑定子槽')
    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'w1',
          field_key: 'speed[0].value',
          source_kind: 'static',
          value: 3.6,
        }),
      ),
    ).rejects.toThrow('没有声明过的绑定子槽')
    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'w1',
          field_key: 'speed',
          source_kind: 'static',
          value: 3.6,
        }),
      ),
    ).resolves.toMatchObject({ ok: true, field_key: 'speed' })

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'p1',
          field_key: 'items[1].value',
          source_kind: 'static',
          value: 1,
        }),
      ),
    ).rejects.toThrow('没有对应的配置实体')

    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'f1',
          field_key: 'feedValues',
          source_kind: 'static',
          value: 'x',
        }),
      ),
    ).rejects.toThrow('没有声明过的绑定子槽')
    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'f1',
          field_key: 'feedValues[0].unknown',
          source_kind: 'static',
          value: 'x',
        }),
      ),
    ).rejects.toThrow('没有声明过的绑定子槽')
    await expect(
      surface.run(
        call('dashboard.write_binding', {
          node_id: 'f1',
          field_key: 'feedValues[2].text',
          source_kind: 'static',
          value: '跳号',
        }),
      ),
    ).rejects.toThrow('连续递增')

    await surface.run(
      call('dashboard.write_binding', {
        node_id: 'f1',
        field_key: 'feedValues[0].level',
        source_kind: 'static',
        value: 'warn',
      }),
    )
    await surface.run(
      call('dashboard.write_binding', {
        node_id: 'f1',
        field_key: 'feedValues[0].text',
        source_kind: 'static',
        value: '第0条',
      }),
    )
    await surface.run(
      call('dashboard.write_binding', {
        node_id: 'f1',
        field_key: 'feedValues[1].text',
        source_kind: 'static',
        value: '第1条',
      }),
    )

    await surface.run(
      call('dashboard.remove_binding', {
        node_id: 'f1',
        field_key: 'feedValues[0].level',
      }),
    )
    const keysAfterPartialDrop =
      editor.nodes.value
        .find((n) => n.id === 'f1')
        ?.bindings.map((b) => b.fieldKey) ?? []
    expect(keysAfterPartialDrop).toEqual([
      'feedValues[0].text',
      'feedValues[1].text',
    ])

    await surface.run(
      call('dashboard.remove_binding', {
        node_id: 'f1',
        field_key: 'feedValues[0].text',
      }),
    )
    const afterCompact =
      editor.nodes.value
        .find((n) => n.id === 'f1')
        ?.bindings.map((b) => ({
          fieldKey: b.fieldKey,
          val: b.staticValueJson,
        })) ?? []
    expect(afterCompact).toEqual([
      { fieldKey: 'feedValues[0].text', val: '第1条' },
    ])

    editor.undo()
    expect(
      editor.nodes.value
        .find((n) => n.id === 'f1')
        ?.bindings.map((b) => b.fieldKey),
    ).toEqual(['feedValues[0].text', 'feedValues[1].text'])

    wrapper.unmount()
  })

  /** 验证大量超长标签节点全选时快照对选中集与标签执行限幅。 */
  it('全选 200 个含超长标签的节点时，快照限幅 selected/selected_ids 并截断标签，总长远低于 40k', () => {
    const many = Array.from({ length: 200 }, (_, i) =>
      makeNode(`0192f0aa-0000-7000-8000-${String(i).padStart(12, '0')}`, {
        configJson: { __label: `大屏设备_${i}_${'长标签内容'.repeat(40)}` },
      }),
    )
    const { editor, surface, wrapper } = setupSurface(many)
    editor.setSelection(many.map((n) => n.id))

    const snap = surface.snapshot()
    expect(snap).toMatchObject({
      node_count: 200,
      selected_count: 200,
      selected_truncated: true,
      is_truncated: true,
      selected_id: many.at(-1)?.id,
    })
    const selectedIds = snap.selected_ids
    const selected = snap.selected
    const listedNodes = snap.nodes
    expect(Array.isArray(selectedIds) ? selectedIds : []).toHaveLength(30)
    expect(Array.isArray(selected) ? selected : []).toHaveLength(30)
    expect(Array.isArray(listedNodes) ? listedNodes : []).toHaveLength(120)
    /**
     * 检查条目集合中的标签长度均在上限以内。
     * @param items 待校验的快照条目列表
     */
    const labelLenOk = (items: unknown): boolean => {
      if (!Array.isArray(items)) return false
      const list: unknown[] = items
      return list.every(
        (item) =>
          typeof item === 'object' &&
          item !== null &&
          'label' in item &&
          typeof item.label === 'string' &&
          item.label.length <= 61,
      )
    }
    expect(labelLenOk(selected)).toBe(true)
    expect(labelLenOk(listedNodes)).toBe(true)
    expect(JSON.stringify(snap).length).toBeLessThan(35_000)

    wrapper.unmount()
  })
})
