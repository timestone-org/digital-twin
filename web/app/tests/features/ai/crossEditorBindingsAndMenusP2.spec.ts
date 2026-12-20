/**
 * @fileoverview 校验跨编辑器点位绑定清理与替换、页签停用收起右键菜单、派生绑定校验与绑定复制重映射行为。
 */
import type {
  AssistantToolCall,
  BindingPayload,
  CollectPoint,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { computeModuleValues } from '@dt/runtime'
import { normalizeTwinConfig } from '@dt/twin-config'
import { normalizeTwin2dConfig } from '@dt/twin2d'
import { DtCheckbox, DtSelect } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { KeepAlive, computed, defineComponent, h, provide, ref } from 'vue'

import BindingPanel from '@/components/binding/BindingPanel.vue'
import BindingSourceEditor from '@/components/binding/BindingSourceEditor.vue'
import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import {
  cloneCopiedBinding,
  copyFieldKeyMap,
  planCopyBindings,
} from '@/features/ai/copyBindings'
import { withPickedPoint } from '@/features/dashboard/bindingSlots'
import { WORKSPACE_PAGE_KEY } from '@/features/workspace/context'
import CanvasContextMenu from '@/pages/DashboardEditor/components/CanvasContextMenu.vue'
import { createEditorSurface } from '@/pages/DashboardEditor/scripts/aiSurface'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import CanvasMenu from '@/pages/Modeling/Canvas/components/CanvasMenu.vue'
import { createTwin2dSurface } from '@/pages/Twin2dEditor/scripts/aiSurface'
import { createTwin2dSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { createTwin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import { useTwin2dBindings } from '@/pages/Twin2dEditor/scripts/useTwin2dBindings'
import { createTwinSurface } from '@/pages/TwinEditor/scripts/aiSurface'
import { createTwinBindingActions } from '@/pages/TwinEditor/scripts/twinBindingActions'
import { createTwinDoc } from '@/pages/TwinEditor/scripts/twinDoc'
import { TWIN_SELECT_MODEL } from '@/pages/TwinEditor/scripts/types'
import { useTwinBindings } from '@/pages/TwinEditor/scripts/useTwinBindings'

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/**
 * 构造绑定载荷测试样例。
 * @param fieldKey 绑定字段键
 * @param over 待覆盖的绑定字段
 */
function makeBinding(
  fieldKey: string,
  over: Partial<BindingPayload> = {},
): BindingPayload {
  return {
    id: `b-${fieldKey}`,
    nodeId: 'n1',
    fieldKey,
    sourceKind: 'opcua',
    nodeKey: 'src:pt',
    staticValueJson: null,
    computeJson: null,
    detailJson: null,
    transformJson: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  }
}

/**
 * 构造采集点位测试样例。
 * @param nodeKey 点位唯一键
 */
function fakePoint(nodeKey: string): CollectPoint {
  return {
    id: 'p1',
    source_id: 's1',
    node_key: nodeKey,
    code: 'PT',
    name: '温度',
    description: '',
    address: 'ns=2;s=PT',
    data_type: 'float',
    unit: '°C',
    sampling_interval_ms: 1000,
    deadband: 0,
    archive_enabled: false,
    archive_max_interval_ms: 60000,
    archive_retention_days: null,
    created_at: '2026-01-01T00:00:00Z',
    updated_at: '2026-01-01T00:00:00Z',
  }
}

/** 验证 TwinEditor 在台账槽上选择 OPC-UA 点位时的来源切换行为。 */
describe('BUG-287: TwinEditor 在 dataset 槽上挑 OPC-UA 点位时切换到 opcua 并清 detailJson', () => {
  /** 验证台账绑定切换为 OPC-UA 点位后清空原有明细与派生配置。 */
  it('将 dataset 绑定干净转为 opcua 而不残留 sourceKind=dataset 或 detailJson', () => {
    const config = normalizeTwinConfig({
      parts: [
        {
          id: 'p1',
          name: '主泵',
          detail: { fields: [{ key: 'temp', label: '温度' }] },
        },
      ],
    })
    const doc = createTwinDoc({
      config,
      bindings: [
        makeBinding('partValues[0].value', {
          sourceKind: 'dataset',
          nodeKey: null,
          detailJson: {
            datasetKey: 'ds:table:col',
            range: { lastWindow: '24h' },
          },
        }),
      ],
    })
    let api!: ReturnType<typeof useTwinBindings>
    const Host = defineComponent({
      /** 初始化并暴露 TwinEditor 绑定组合式接口。 */
      setup() {
        api = useTwinBindings(
          () => doc,
          () => 'd1',
          () => 'n1',
          () => doc.config.value,
        )
        return () => h('div')
      },
    })
    const wrapper = mount(Host)

    api.pickingFieldKey.value = 'partValues[0].value'
    api.pickPoint(fakePoint('src1:temp_01'))

    const updated = doc.bindings.value.find(
      (one) => one.fieldKey === 'partValues[0].value',
    )
    expect(updated).toMatchObject({
      sourceKind: 'opcua',
      nodeKey: 'src1:temp_01',
      detailJson: null,
      staticValueJson: null,
      computeJson: null,
    })
    wrapper.unmount()
  })
})

/** 验证右键菜单在视图停用或页签失活时自动收起。 */
describe('BUG-296: KeepAlive 停用或页签失活时收起 Teleport 右键菜单并解绑捕获监听', () => {
  /** 验证大屏编辑器右键菜单停用或失活后立即移除并停止拦截 Esc。 */
  it('DashboardEditor CanvasContextMenu 停用后立即移除浮层、触发 close 且不再拦截 Esc', async () => {
    const show = ref(true)
    const active = ref(true)
    const closed = vi.fn()
    const menuState = ref<{
      at: { x: number; y: number }
      nodeId: string | null
      groups: Array<{
        key: string
        items: Array<{
          action: 'copy'
          label: string
          keys: string
          disabled: boolean
          danger: boolean
        }>
      }>
      overlapping: []
    } | null>({
      at: { x: 40, y: 40 },
      nodeId: 'n1',
      groups: [
        {
          key: 'g1',
          items: [
            {
              action: 'copy',
              label: '复制',
              keys: '⌘C',
              disabled: false,
              danger: false,
            },
          ],
        },
      ],
      overlapping: [],
    })

    const Inner = defineComponent({
      /** 渲染大屏画布右键菜单。 */
      setup() {
        return () =>
          h(CanvasContextMenu, {
            menu: menuState.value,
            onClose: closed,
          })
      },
    })
    const Host = defineComponent({
      /** 提供工作区页签上下文并承载大屏右键菜单。 */
      setup() {
        provide(WORKSPACE_PAGE_KEY, { key: 'dash', active, cached: true })
        return () => h(KeepAlive, null, () => (show.value ? h(Inner) : null))
      },
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await flushPromises()
    expect(document.body.querySelector('.dt-ctxmenu')).not.toBeNull()

    show.value = false
    await flushPromises()
    expect(document.body.querySelector('.dt-ctxmenu')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(1)

    const esc = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    })
    window.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(false)

    show.value = true
    await flushPromises()
    expect(document.body.querySelector('.dt-ctxmenu')).not.toBeNull()

    active.value = false
    await flushPromises()
    expect(document.body.querySelector('.dt-ctxmenu')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(2)

    active.value = true
    await flushPromises()
    expect(document.body.querySelector('.dt-ctxmenu')).not.toBeNull()
    wrapper.unmount()
  })

  /** 验证建模画布右键菜单停用或失活后立即移除并停止拦截 Esc。 */
  it('Modeling CanvasMenu 停用与页签失活后立即移除浮层、触发 close 且不再拦截 Esc', async () => {
    const show = ref(true)
    const active = ref(true)
    const closed = vi.fn()
    const menuState = ref({
      at: { x: 60, y: 60 },
      groups: [
        {
          key: 'g1',
          items: [
            {
              action: 'remove' as const,
              label: '删除',
              keys: 'Del',
              disabled: false,
              danger: true,
            },
          ],
        },
      ],
    })

    const Inner = defineComponent({
      /** 渲染建模画布右键菜单。 */
      setup() {
        return () =>
          h(CanvasMenu, {
            menu: menuState.value,
            onClose: closed,
          })
      },
    })
    const Host = defineComponent({
      /** 提供工作区页签上下文并承载建模右键菜单。 */
      setup() {
        provide(WORKSPACE_PAGE_KEY, { key: 'model', active, cached: true })
        return () => h(KeepAlive, null, () => (show.value ? h(Inner) : null))
      },
    })
    const wrapper = mount(Host, { attachTo: document.body })
    await flushPromises()
    expect(document.body.querySelector('.dt-ml-menu')).not.toBeNull()

    show.value = false
    await flushPromises()
    expect(document.body.querySelector('.dt-ml-menu')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(1)

    const esc = new KeyboardEvent('keydown', {
      key: 'Escape',
      cancelable: true,
    })
    window.dispatchEvent(esc)
    expect(esc.defaultPrevented).toBe(false)

    show.value = true
    await flushPromises()
    expect(document.body.querySelector('.dt-ml-menu')).not.toBeNull()

    active.value = false
    await flushPromises()
    expect(document.body.querySelector('.dt-ml-menu')).toBeNull()
    expect(closed).toHaveBeenCalledTimes(2)

    active.value = true
    await flushPromises()
    expect(document.body.querySelector('.dt-ml-menu')).not.toBeNull()
    wrapper.unmount()
  })
})

/** 验证各编辑器替换归档绑定点位时保留分桶与时区参数。 */
describe('BUG-297: 三大编辑器替换 archive 绑定点位时保留 interval、aggregate 与 timezone', () => {
  const archiveBinding = makeBinding('series[0].value', {
    sourceKind: 'archive',
    nodeKey: null,
    detailJson: {
      nodeKey: 'src:old_pt',
      range: { lastWindow: '24h' },
      interval: '1h',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    },
  })

  /** 验证 withPickedPoint 对归档与普通绑定的点位替换行为。 */
  it('withPickedPoint 保留分桶参数并兜底缺省范围，普通绑定仅写 nodeKey', () => {
    expect(withPickedPoint(archiveBinding, 'src:new_pt').detailJson).toEqual({
      nodeKey: 'src:new_pt',
      range: { lastWindow: '24h' },
      interval: '1h',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    })
    const emptyArchive = makeBinding('s', {
      sourceKind: 'archive',
      detailJson: null,
    })
    expect(withPickedPoint(emptyArchive, 'src:p2').detailJson).toEqual({
      nodeKey: 'src:p2',
      range: { lastWindow: '1h' },
    })
    expect(
      withPickedPoint(makeBinding('x', { sourceKind: 'opcua' }), 'src:p3')
        .nodeKey,
    ).toBe('src:p3')
  })

  /** 验证大屏、三维孪生与二维孪生编辑器替换归档点位均保留历史参数。 */
  it('DashboardEditor、TwinEditor 与 Twin2dEditor 挑点替换均保留历史分桶参数', () => {
    let dashEditor!: DashboardEditor
    let dashActions!: ReturnType<typeof createEditorActions>
    const dashWrap = mount(
      defineComponent({
        /** 初始化大屏编辑器实例及绑定操作集合。 */
        setup() {
          dashEditor = useDashboardEditor(() => undefined)
          dashEditor.reset([
            {
              id: 'n1',
              dashboardId: 'd1',
              parentId: null,
              clientKey: null,
              moduleType: 'demo',
              x: 0,
              y: 0,
              w: 100,
              h: 100,
              zIndex: 0,
              isVisible: true,
              configJson: {},
              createdAt: '',
              updatedAt: '',
              bindings: [archiveBinding],
            },
          ])
          dashEditor.select('n1')
          dashActions = createEditorActions({
            editor: dashEditor,
            dashboardId: () => 'd1',
            getManifest: () => undefined,
            design: () => ({ width: 1920, height: 1080 }),
          })
          return () => h('div')
        },
      }),
    )
    dashActions.applyPickedPoint('series[0].value', 'src:dash_new')
    expect(dashEditor.nodes.value[0]?.bindings[0]?.detailJson).toEqual({
      nodeKey: 'src:dash_new',
      range: { lastWindow: '24h' },
      interval: '1h',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    })
    dashWrap.unmount()

    const twinDoc = createTwinDoc({
      config: normalizeTwinConfig({}),
      bindings: [archiveBinding],
    })
    const twinActions = createTwinBindingActions(twinDoc, () => 'n1')
    twinActions.applyPickedPoint('series[0].value', 'src:twin_new')
    expect(twinDoc.bindings.value[0]?.detailJson).toEqual({
      nodeKey: 'src:twin_new',
      range: { lastWindow: '24h' },
      interval: '1h',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    })

    const twin2dDoc = createTwin2dDoc({
      config: normalizeTwin2dConfig({}),
      bindings: [archiveBinding],
    })
    let t2Bindings!: ReturnType<typeof useTwin2dBindings>
    const t2Wrap = mount(
      defineComponent({
        /** 初始化二维孪生绑定组合式接口。 */
        setup() {
          t2Bindings = useTwin2dBindings(
            () => twin2dDoc,
            () => 'd1',
            () => 'n1',
          )
          return () => h('div')
        },
      }),
    )
    t2Bindings.pickingFieldKey.value = 'series[0].value'
    t2Bindings.pickPoint(fakePoint('src:t2_new'))
    expect(twin2dDoc.bindings.value[0]?.detailJson).toEqual({
      nodeKey: 'src:t2_new',
      range: { lastWindow: '24h' },
      interval: '1h',
      aggregate: 'max',
      timezone: 'Asia/Shanghai',
    })
    t2Wrap.unmount()
  })
})

/** 验证派生绑定编辑保留精度、禁止自引用输入并检测运行态成环。 */
describe('BUG-298: 派生绑定编辑保留 precision、界面不提供自槽输入且运行态捕获自环', () => {
  /** 验证修改派生配置时保留精度、排除自身槽位并报告自环错误。 */
  it('修改运算或勾选输入时保留 precision，并过滤掉自身槽位复选框', async () => {
    const written: BindingPayload[] = []
    const bindings: BindingPayload[] = [
      makeBinding('a', { sourceKind: 'static', staticValueJson: 10 }),
      makeBinding('b', { sourceKind: 'static', staticValueJson: 20 }),
      makeBinding('total', {
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: { op: 'sum', inputs: ['a'], precision: 2 },
      }),
    ]
    const panelWrap = mount(BindingPanel, {
      props: {
        specs: [
          { key: 'a', label: 'A', dataType: 'number' },
          { key: 'b', label: 'B', dataType: 'number' },
          { key: 'total', label: '总计', dataType: 'number' },
        ],
        bindings,
        onWrite: (next: BindingPayload) => written.push(next),
      },
    })
    await flushPromises()

    const editors = panelWrap.findAllComponents(BindingSourceEditor)
    const totalEditor = editors[2]
    expect(totalEditor).toBeDefined()
    const checkboxes = totalEditor?.findAllComponents(DtCheckbox) ?? []
    expect(checkboxes.map((box) => box.props('label'))).toEqual(['a', 'b'])

    totalEditor?.getComponent(DtSelect).vm.$emit('update:modelValue', 'avg')
    checkboxes[1]?.vm.$emit('update:modelValue', true)
    await flushPromises()

    expect(written[0]?.computeJson).toEqual({
      op: 'avg',
      inputs: ['a'],
      precision: 2,
    })
    expect(written[1]?.computeJson).toEqual({
      op: 'sum',
      inputs: ['a', 'b'],
      precision: 2,
    })
    panelWrap.unmount()

    const directWritten: BindingPayload[] = []
    const directWrap = mount(BindingSourceEditor, {
      props: {
        spec: { key: 'total', label: '总计', dataType: 'number' },
        binding: makeBinding('total', {
          sourceKind: 'computed',
          nodeKey: null,
          computeJson: { op: 'sum', inputs: ['a'] },
        }),
        siblingKeys: ['a', 'total'],
        onWrite: (next: BindingPayload) => directWritten.push(next),
      },
    })
    expect(
      directWrap.findAllComponents(DtCheckbox).map((box) => box.props('label')),
    ).toEqual(['a'])
    directWrap.getComponent(DtSelect).vm.$emit('update:modelValue', 'max')
    await flushPromises()
    expect(directWritten[0]?.computeJson).toEqual({ op: 'max', inputs: ['a'] })
    directWrap.unmount()

    const evalOut = computeModuleValues({
      specs: [],
      bindings: [
        makeBinding('total', {
          sourceKind: 'computed',
          nodeKey: null,
          computeJson: { op: 'sum', inputs: ['total'] },
        }),
      ],
      read: () => ({ state: 'ok', value: null }),
    })
    expect(evalOut.values).toEqual({ total: null })
    expect(evalOut.slots.total?.state).toBe('error')
    expect(evalOut.errors.total).toBeTruthy()
  })
})

/** 验证复制绑定时重映射派生输入并保持嵌套配置相互独立。 */
describe('BUG-301: dashboard.copy_bindings 重映射派生输入并深拷贝嵌套载荷', () => {
  /**
   * 构造工具调用测试对象。
   * @param name 工具名称
   * @param args 工具调用参数
   */
  const call = (
    name: string,
    args: Record<string, unknown>,
  ): AssistantToolCall => ({ call_id: 'c1', name, arguments: args })

  /** 验证三维与二维孪生编辑器复制派生绑定时重映射输入并隔离引用。 */
  it('TwinEditor 与 Twin2dEditor 复制派生绑定时重映射 inputs 并深拷贝 JSON 载荷', async () => {
    const twinConfig = normalizeTwinConfig({
      panels: [
        {
          id: 'panel-a',
          title: 'A',
          fields: [
            { key: 'f1', label: '输入1' },
            { key: 'f2', label: '输入2' },
            { key: 'sum', label: '总计' },
          ],
        },
        {
          id: 'panel-b',
          title: 'B',
          fields: [
            { key: 'f1', label: '输入1' },
            { key: 'f2', label: '输入2' },
            { key: 'sum', label: '总计' },
          ],
        },
      ],
    })
    const srcCompute = makeBinding('panelValues[2].value', {
      sourceKind: 'computed',
      nodeKey: null,
      computeJson: {
        op: 'sum',
        inputs: ['panelValues[0].value', 'panelValues[1].value'],
        precision: 1,
      },
      transformJson: { scale: 2 },
    })
    const twinDoc = createTwinDoc({
      config: twinConfig,
      bindings: [
        makeBinding('panelValues[0].value', {
          sourceKind: 'static',
          staticValueJson: { raw: [1] },
        }),
        makeBinding('panelValues[1].value', {
          sourceKind: 'archive',
          nodeKey: null,
          detailJson: { nodeKey: 's:b', range: { lastWindow: '1h' } },
        }),
        srcCompute,
      ],
    })
    const twinSurface = createTwinSurface({
      config: () => twinDoc.config.value,
      patchConfig: (next) => twinDoc.commit(next),
      bindings: () => twinDoc.bindings.value,
      write: (b) => twinDoc.commitBindings([...twinDoc.bindings.value, b]),
      writeMany: (list) =>
        twinDoc.commitBindings([...twinDoc.bindings.value, ...list]),
      drop: () => undefined,
      nodeId: () => 'n1',
      nodeLabel: () => '3D',
      moduleType: () => 'twin-view',
      selection: () => TWIN_SELECT_MODEL,
      stage: () => null,
      read: () => undefined,
      save: () => Promise.resolve({ isSaved: true, message: '' }),
      savedVersion: () => 1,
    })
    await twinSurface.run(
      call('dashboard.copy_bindings', {
        from_entity_id: 'panel-a',
        to_entity_id: 'panel-b',
      }),
    )
    const copiedTwin = twinDoc.bindings.value.find(
      (b) => b.fieldKey === 'panelValues[5].value',
    )
    expect(copiedTwin?.computeJson).toEqual({
      op: 'sum',
      inputs: ['panelValues[3].value', 'panelValues[4].value'],
      precision: 1,
    })
    expect(copiedTwin?.computeJson).not.toBe(srcCompute.computeJson)
    expect(copiedTwin?.computeJson?.inputs).not.toBe(
      srcCompute.computeJson?.inputs,
    )
    expect(copiedTwin?.transformJson).not.toBe(srcCompute.transformJson)
    const copiedStatic = twinDoc.bindings.value.find(
      (b) => b.fieldKey === 'panelValues[3].value',
    )
    expect(copiedStatic?.staticValueJson).toEqual({ raw: [1] })
    expect(copiedStatic?.staticValueJson).not.toBe(
      twinDoc.bindings.value[0]?.staticValueJson,
    )
    const copiedArchive = twinDoc.bindings.value.find(
      (b) => b.fieldKey === 'panelValues[4].value',
    )
    expect(copiedArchive?.detailJson).not.toBe(
      twinDoc.bindings.value[1]?.detailJson,
    )

    const t2Config = normalizeTwin2dConfig({
      nodes: [
        { id: 'box1', styleId: 'water-tank', x: 0, y: 0 },
        { id: 'box2', styleId: 'water-tank', x: 100, y: 0 },
      ],
    })
    const t2Doc = createTwin2dDoc({
      config: t2Config,
      bindings: [
        makeBinding('nodeValues[0].value', {
          sourceKind: 'static',
          staticValueJson: 5,
        }),
        makeBinding('nodeValues[1].value', {
          sourceKind: 'computed',
          nodeKey: null,
          computeJson: { op: 'sum', inputs: ['nodeValues[0].value'] },
        }),
      ],
    })
    const t2Surface = createTwin2dSurface({
      config: () => t2Doc.config.value,
      bindings: () => t2Doc.bindings.value,
      patchConfig: t2Doc.commit,
      write: () => undefined,
      writeMany: (list) =>
        t2Doc.commitBindings([...t2Doc.bindings.value, ...list]),
      drop: () => undefined,
      nodeId: () => 'n1',
      nodeLabel: () => '2D',
      moduleType: () => 'twin-2d-view',
      selection: createTwin2dSelection(),
      read: () => undefined,
      save: () => Promise.resolve({ isSaved: true, message: null }),
      savedVersion: () => 1,
    })
    await t2Surface.run(
      call('dashboard.copy_bindings', {
        from_entity_id: 'box1',
        to_entity_id: 'box2',
      }),
    )
    expect(
      t2Doc.bindings.value.find((b) => b.fieldKey === 'nodeValues[3].value')
        ?.computeJson,
    ).toEqual({ op: 'sum', inputs: ['nodeValues[2].value'] })
  })

  /** 验证大屏编辑器跨节点重排行复制派生绑定时按名称重映射。 */
  it('DashboardEditor 跨节点重排行复制派生绑定时按名称重映射且不产生自环', async () => {
    const pieManifest: ModuleManifest = {
      type: 'pie-chart',
      displayName: '饼图',
      category: '图表',
      defaultSize: { width: 200, height: 200 },
      configSchema: [],
      bindings: [
        {
          key: 'sliceValues',
          label: '切片',
          dataType: 'number',
          isArray: true,
          isEntityPinned: true,
          arrayFields: [{ key: 'value', label: '值', dataType: 'number' }],
        },
      ],
      bindingRowCounts: () => ({ sliceValues: 3 }),
      bindingRowLabels: (cfg) => {
        const names = Array.isArray(cfg.names) ? (cfg.names as string[]) : []
        return Object.fromEntries(
          names.map((title, idx) => [
            `sliceValues[${idx}].value`,
            { title, id: `s-${idx}` },
          ]),
        )
      },
      component: () => Promise.resolve({ default: {} }),
    }
    /**
     * 构造带指定名称与绑定的大屏饼图节点。
     * @param id 节点编号
     * @param names 切片名称列表
     * @param bindings 节点绑定列表
     */
    const dashNode = (
      id: string,
      names: string[],
      bindings: BindingPayload[],
    ): DashboardNodePayload => ({
      id,
      dashboardId: 'd1',
      parentId: null,
      clientKey: null,
      moduleType: 'pie-chart',
      x: 0,
      y: 0,
      w: 200,
      h: 200,
      zIndex: 0,
      isVisible: true,
      configJson: { names },
      createdAt: '',
      updatedAt: '',
      bindings,
    })
    let dashEditor!: DashboardEditor
    let dashSurface!: ReturnType<typeof createEditorSurface>
    const dashWrap = mount(
      defineComponent({
        /** 初始化大屏编辑器及其工作面实例。 */
        setup() {
          dashEditor = useDashboardEditor(() => pieManifest)
          dashEditor.reset([
            dashNode(
              'pieA',
              ['A相', 'B相', '总计'],
              [
                makeBinding('sliceValues[0].value', {
                  sourceKind: 'static',
                  staticValueJson: 40,
                }),
                makeBinding('sliceValues[1].value', {
                  sourceKind: 'static',
                  staticValueJson: 60,
                }),
                makeBinding('sliceValues[2].value', {
                  sourceKind: 'computed',
                  nodeKey: null,
                  computeJson: {
                    op: 'sum',
                    inputs: ['sliceValues[0].value', 'sliceValues[1].value'],
                  },
                }),
              ],
            ),
            dashNode('pieB', ['总计', 'B相', 'A相'], []),
          ])
          dashSurface = createEditorSurface({
            editor: dashEditor,
            actions: createEditorActions({
              editor: dashEditor,
              dashboardId: () => 'd1',
              getManifest: () => pieManifest,
              design: () => ({ width: 1920, height: 1080 }),
            }),
            arrange: createArrangeActions({
              editor: dashEditor,
              getManifest: () => pieManifest,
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
            getManifest: () => pieManifest,
          })
          return () => h('div')
        },
      }),
    )
    await dashSurface.run(
      call('dashboard.copy_bindings', {
        from_node_id: 'pieA',
        to_node_id: 'pieB',
      }),
    )
    const pieBTotal = dashEditor.nodes.value
      .find((n) => n.id === 'pieB')
      ?.bindings.find((b) => b.fieldKey === 'sliceValues[0].value')
    expect(pieBTotal?.computeJson).toEqual({
      op: 'sum',
      inputs: ['sliceValues[2].value', 'sliceValues[1].value'],
    })
    dashWrap.unmount()
  })

  /** 验证复制计划阶段拦截缺失映射和潜在自环并保留外部共享槽输入。 */
  it('计划阶段拦截缺失输入映射与潜在自环，但允许外部共享槽输入', () => {
    const unmappedPlan = planCopyBindings({
      from: {
        rows: [
          {
            slotKey: 'v',
            index: 0,
            fieldKey: 'v[0].x',
            label: '独有',
            entityId: '',
          },
          {
            slotKey: 'v',
            index: 1,
            fieldKey: 'v[1].x',
            label: '总计',
            entityId: '',
          },
        ],
        bindings: [
          makeBinding('v[1].x', {
            sourceKind: 'computed',
            nodeKey: null,
            computeJson: { op: 'sum', inputs: ['v[0].x'] },
          }),
        ],
      },
      to: {
        rows: [
          {
            slotKey: 'v',
            index: 0,
            fieldKey: 'v[0].x',
            label: '总计',
            entityId: '',
          },
        ],
        bindings: [],
      },
      match: 'by_label',
      isDryRun: true,
    })
    expect(unmappedPlan.copied).toEqual([])
    expect(unmappedPlan.skipped[0]?.reason).toContain('未匹配到对应槽位')

    const selfCyclePlan = planCopyBindings({
      from: {
        rows: [
          {
            slotKey: 'v',
            index: 0,
            fieldKey: 'v[0].x',
            label: '总计',
            entityId: '',
          },
        ],
        bindings: [
          makeBinding('v[0].x', {
            sourceKind: 'computed',
            nodeKey: null,
            computeJson: { op: 'sum', inputs: ['v[5].x'] },
          }),
        ],
      },
      to: {
        rows: [
          {
            slotKey: 'v',
            index: 5,
            fieldKey: 'v[5].x',
            label: '总计',
            entityId: '',
          },
        ],
        bindings: [],
      },
      match: 'by_label',
      isDryRun: true,
    })
    expect(selfCyclePlan.copied).toEqual([])
    expect(selfCyclePlan.skipped[0]?.reason).toContain('自引用')

    const extMap = copyFieldKeyMap(
      [
        {
          slotKey: 'v',
          index: 0,
          fieldKey: 'v[0].x',
          label: '总计',
          entityId: '',
        },
      ],
      [
        {
          slotKey: 'v',
          index: 1,
          fieldKey: 'v[1].x',
          label: '总计',
          entityId: '',
        },
      ],
      'by_label',
      [{ from_field_key: 'v[0].x', to_field_key: 'v[1].x' }],
    )
    const clonedExt = cloneCopiedBinding(
      'n1',
      'v[1].x',
      makeBinding('v[0].x', {
        sourceKind: 'computed',
        nodeKey: null,
        computeJson: { op: 'sum', inputs: ['ambient'] },
      }),
      extMap,
    )
    expect(clonedExt.computeJson?.inputs).toEqual(['ambient'])
  })
})
