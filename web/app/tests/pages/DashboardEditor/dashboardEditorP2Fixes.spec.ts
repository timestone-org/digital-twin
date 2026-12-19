/**
 * @fileoverview 回归测试：DashboardEditor 后台页签不截获空格键（BUG-289）、图层树拖拽 MIME 与离开/结束清理（BUG-291）、
 * AI 写删绑定严格校验标量/非固定数组连续性（BUG-309）及快照选中集与标签限幅（BUG-311）。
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

function getManifest(moduleType: string): ModuleManifest | undefined {
  if (moduleType === 'wind-compass') return WIND_MANIFEST
  if (moduleType === 'info-feed') return FEED_MANIFEST
  if (moduleType === 'pinned-card') return PINNED_MANIFEST
  return undefined
}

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

describe('BUG-289: DashboardEditor 后台 KeepAlive 页签不拦截全局空格键', () => {
  it('页签失活时立即释放平移态，且不再对 Space keydown/keyup 调用 preventDefault', async () => {
    const active = ref(true)
    const show = ref(true)
    let viewportApi!: ReturnType<typeof useCanvasViewport>

    const Inner = defineComponent({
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

    // 切走页签：立即退出平移态，随后的 keyup/keydown 不得再阻止其他页签默认行为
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

    // 重新激活后再由 KeepAlive 停用，也同样释放平移态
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

describe('BUG-291: LayerTree 拖拽清理与 MIME 守卫', () => {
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

    // 1) 正常图层拖拽经过 rowA 显示插入线，移入其子元素不闪烁，离开行后清除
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

    // 2) 再次 dragover 后触发 dragend：清掉插入线与拖拽态，后续 drop 不再触发 move
    fireDrag(rowA, 'dragover', { clientY: 2 })
    await flushPromises()
    expect(rows[0]?.classes()).toContain('dt-layer__row--before')
    fireDrag(rowB, 'dragend')
    await flushPromises()
    expect(rows[0]?.classes()).not.toContain('dt-layer__row--before')

    fireDrag(rowA, 'drop', { clientY: 2 })
    expect(wrapper.emitted('move')).toBeUndefined()

    // 3) 即使处于活动 dragId 下，外部无关 MIME 拖拽也不得高亮或落库换父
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

    // 合法图层拖到 rootDrop 允许 dragover 并触发 move
    const validRootOver = fireDrag(rootDrop, 'dragover')
    expect(validRootOver.defaultPrevented).toBe(true)
    fireDrag(rootDrop, 'drop')
    expect(wrapper.emitted('move')?.[0]).toEqual(['layer-b', null])

    wrapper.unmount()
  })
})

describe('BUG-309 & BUG-311: DashboardEditor AI 绑点严格校验与快照限幅', () => {
  function setupSurface(initialNodes: DashboardNodePayload[]) {
    let editor!: DashboardEditor
    let surface!: ReturnType<typeof createEditorSurface>
    const Host = defineComponent({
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

  function call(
    name: string,
    args: Record<string, unknown>,
  ): AssistantToolCall {
    return { call_id: 'c1', name, arguments: args }
  }

  it('拒绝标量槽带下标及非法子槽，阻止非固定数组槽跳号写入并在删空前序行时自动紧凑重排', async () => {
    const { editor, surface, wrapper } = setupSurface([
      makeNode('w1', { moduleType: 'wind-compass' }),
      makeNode('f1', { moduleType: 'info-feed' }),
      makeNode('p1', { moduleType: 'pinned-card' }),
    ])

    // 标量槽：裸键通过，带下标或子槽拒绝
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

    // 实体固定数组槽：超出配置实体数仍报错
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

    // 非固定数组槽：裸数组键、非法子槽、跳号写入全部拒绝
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

    // 连续写入第 0 行两个子槽 + 第 1 行一个子槽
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

    // 删第 0 行其中一个子槽不破坏连续性：第 1 行不动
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

    // 删空第 0 行最后一条绑定：自动把第 1 行前移至第 0 行，避免产生断号且单步可撤销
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
