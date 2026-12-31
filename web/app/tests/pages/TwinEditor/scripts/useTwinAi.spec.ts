/** @fileoverview 孪生编辑器工作面登记、上下文快照、实时读数、绑定编辑与保存流程的测试。 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
  PointSample,
} from '@dt/contracts'
import { normalizeTwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { createPinia } from 'pinia'
import { computed, defineComponent, h, ref } from 'vue'
import type { Ref } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  __resetSurfaces,
  activeSurface,
  runClientTool,
} from '@/features/ai/surfaces'
import { createBinding } from '@/features/dashboard/editorDoc'
import { createTwinDoc, type TwinDoc } from '@/pages/TwinEditor/scripts/twinDoc'
import {
  useTwinBindings,
  type TwinBindings,
} from '@/pages/TwinEditor/scripts/useTwinBindings'
import type { TwinEditorPage } from '@/pages/TwinEditor/scripts/useTwinEditorPage'
import { useTwinAi } from '@/pages/TwinEditor/scripts/useTwinAi'
import { TWIN_SELECT_MODEL } from '@/pages/TwinEditor/scripts/types'
import type { TwinSelection } from '@/pages/TwinEditor/scripts/types'

// 测试用默认孪生配置
const CONFIG = normalizeTwinConfig({
  anchors: [{ id: 'a1', name: '1号机组出口' }],
})

// 测试用大屏节点
const NODE: DashboardNodePayload = {
  id: 'n1',
  dashboardId: 'd1',
  parentId: null,
  clientKey: null,
  moduleType: 'twin-view',
  x: 0,
  y: 0,
  w: 1280,
  h: 720,
  zIndex: 1,
  isVisible: true,
  configJson: { __label: '厂区三维' },
  bindings: [],
  createdAt: '',
  updatedAt: '',
}

// 测试用实时点位样本
const SAMPLE: PointSample = {
  state: 'ok',
  value: 42,
  timestampMs: 7,
  quality: 'good',
}

/** 助手工作面测试夹具状态。 */
interface Harness {
  save: ReturnType<typeof vi.fn<() => Promise<boolean>>>
  saveError: Ref<string | null>
  conflict: Ref<string | null>
  selection: Ref<TwinSelection>
  /** 已查询的点位键列表。 */
  asked: string[]
}

// 测试用大屏载荷
const DASHBOARD: DashboardPayload = {
  id: 'd1',
  projectId: 'p1',
  name: '一号屏',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  rowVersion: 9,
  schemaVersion: 1,
  isPublic: false,
  chromeJson: {},
  themeJson: {},
  createdAt: '',
  updatedAt: '',
  nodes: [NODE],
}

/**
 * 构造测试用页面控制器对象。
 * @param harness 测试夹具状态
 * @param doc 可选文档态实例
 */
function pageOf(harness: Harness, doc: TwinDoc | null): TwinEditorPage {
  const dashboard = ref<DashboardPayload | null>(DASHBOARD)
  return {
    doc: computed(() => doc),
    dashboard,
    node: computed(() => NODE),
    targetSize: computed(() => ({ width: 1280, height: 720 })),
    loading: ref(false),
    saving: ref(false),
    error: computed(() => null),
    saveError: computed(() => harness.saveError.value),
    conflict: harness.conflict,
    save: harness.save,
    reload: vi.fn(() => Promise.resolve()),
    dispose: vi.fn(),
  }
}

/**
 * 构造测试用绑定控制器对象。
 * @param harness 测试夹具状态
 * @param bindings 初始绑定列表
 */
function bindingsOf(
  harness: Harness,
  bindings: BindingPayload[],
): TwinBindings {
  return {
    bindings: computed(() => bindings),
    write: vi.fn(),
    writeMany: vi.fn(),
    bind: vi.fn(),
    drop: vi.fn(),
    removeRow: vi.fn(),
    pickingFieldKey: ref<string | null>(null),
    pickingLabel: computed(() => null),
    pickPoint: vi.fn(),
    closePicker: vi.fn(),
    liveValues: computed(() => undefined),
    datasetWarning: computed(() => ''),
    readBinding: () => () => ({ state: 'pending' }),
    readSample: (nodeKey) => {
      harness.asked.push(nodeKey)
      return nodeKey === 'src:A' ? SAMPLE : undefined
    },
  }
}

/**
 * 挂载接入助手工作面的测试宿主组件。
 * @param bindings 初始绑定列表
 * @param doc 可选文档态实例
 */
function setup(bindings: BindingPayload[] = [], doc: TwinDoc | null = null) {
  const harness: Harness = {
    save: vi.fn(() => Promise.resolve(true)),
    saveError: ref<string | null>(null),
    conflict: ref<string | null>(null),
    selection: ref<TwinSelection>(TWIN_SELECT_MODEL),
    asked: [],
  }
  const host = defineComponent({
    /** 初始化测试宿主组件。 */
    setup() {
      const page = pageOf(harness, doc)
      /** 读取当前生效的孪生配置。 */
      const config = () => page.doc.value?.config.value ?? CONFIG
      const binding =
        doc === null
          ? bindingsOf(harness, bindings)
          : useTwinBindings(
              () => page.doc.value,
              () => DASHBOARD.id,
              () => NODE.id,
              config,
            )
      useTwinAi(
        page,
        binding,
        config,
        () => harness.selection.value,
        () => null,
      )
      return () => h('div')
    },
  })
  return {
    harness,
    wrapper: mount(host, { global: { plugins: [createPinia()] } }),
  }
}

/** 获取当前已登记的助手工作面。 */
function surface() {
  const found = activeSurface()
  if (found === null) throw new Error('这一页没登记工作面')
  return found
}

beforeEach(() => {
  __resetSurfaces()
})

afterEach(() => {
  __resetSurfaces()
})

/** 测试工作面登记与注销行为。 */
describe('登记', () => {
  /** 验证挂载后登记孪生编辑器工作面。 */
  it('挂上就登记孪生编辑器这个工作面', () => {
    setup()

    expect(surface().kind).toBe('twin-editor')
  })

  /** 验证卸载后自动注销当前工作面。 */
  it('卸下来就撤掉，助手不会对着一个已经没了的页面动手', () => {
    const { wrapper } = setup()

    wrapper.unmount()

    expect(activeSurface()).toBeNull()
  })
})

/** 测试工作面快照内容。 */
describe('快照', () => {
  /** 验证快照包含大屏节点显示名称。 */
  it('带上大屏上那个节点的名字，不是模块类型', () => {
    setup()

    expect(surface().snapshot().node_label).toBe('厂区三维')
  })

  /** 验证快照包含当前选中的大纲实体信息。 */
  it('用户在大纲里选中的那一个一路透到快照里', () => {
    const { harness } = setup()

    harness.selection.value = { kind: 'anchors', id: 'a1' }

    expect(surface().snapshot().selected).toEqual([
      {
        kind: 'anchor',
        section: 'anchors',
        id: 'a1',
        name: '1号机组出口',
        folder: null,
      },
    ])
  })
})

/** 测试实时读数查询工具行为。 */
describe('读数', () => {
  /** 验证实时读数通过页面缓存读取点位值。 */
  it('问的是页面那份快照缓存，不另开一份', async () => {
    const { harness } = setup([
      {
        ...createBinding('n1', 'anchorValues[0].value'),
        sourceKind: 'opcua',
        nodeKey: 'src:A',
      },
    ])

    const report = (await surface().run({
      call_id: 'c1',
      name: 'dashboard.read_values',
      arguments: {},
    })) as { items: Record<string, unknown>[] }

    expect(harness.asked).toContain('src:A')
    expect(report.items[0]).toMatchObject({ value: 42, status: 'has_value' })
  })
})

/** 测试绑定复制与单条写入的撤销边界。 */
describe('复制绑定', () => {
  /** 验证复制绑定支持单步撤销恢复。 */
  it('一次撤销恢复复制前的全部绑定', async ({ onTestFinished }) => {
    const fields = [
      { key: 'temp', label: '温度' },
      { key: 'flow', label: '流量' },
    ]
    const config = normalizeTwinConfig({
      panels: [
        { id: 'source', fields },
        { id: 'target', fields },
      ],
    })
    const before: BindingPayload[] = [
      {
        ...createBinding(NODE.id, 'panelValues[0].value'),
        sourceKind: 'opcua',
        nodeKey: 'src:temp',
      },
      {
        ...createBinding(NODE.id, 'panelValues[1].value'),
        sourceKind: 'opcua',
        nodeKey: 'src:flow',
      },
      {
        ...createBinding(NODE.id, 'panelValues[2].value'),
        sourceKind: 'opcua',
        nodeKey: 'old:temp',
      },
    ]
    const doc = createTwinDoc({ config, bindings: before })
    const { wrapper } = setup([], doc)
    onTestFinished(() => wrapper.unmount())

    await runClientTool({
      call_id: 'c1',
      name: 'dashboard.copy_bindings',
      arguments: { from_entity_id: 'source', to_entity_id: 'target' },
    })

    expect(doc.bindings.value.map((binding) => binding.nodeKey)).toEqual([
      'src:temp',
      'src:flow',
      'src:temp',
      'src:flow',
    ])
    doc.undo()
    expect(doc.bindings.value).toEqual(before)
  })

  /** 验证单条绑定写入独立成帧且不与前后编辑合并。 */
  it('单条 write_binding 前后闭合合并窗口，不覆盖前序手动编辑也不并入后续编辑', async ({
    onTestFinished,
  }) => {
    const doc = createTwinDoc({ config: CONFIG, bindings: [] })
    const { wrapper } = setup([], doc)
    onTestFinished(() => wrapper.unmount())

    const manualBefore: BindingPayload = {
      ...createBinding(NODE.id, 'anchorValues[0].value'),
      sourceKind: 'static',
      staticValueJson: 10,
    }
    doc.commitBindings(
      [manualBefore],
      `binding:${NODE.id}:anchorValues[0].value`,
    )

    await runClientTool({
      call_id: 'c-ai-write',
      name: 'dashboard.write_binding',
      arguments: {
        field_key: 'anchorValues[0].value',
        source_kind: 'static',
        value: 20,
      },
    })

    const current = doc.bindings.value[0]
    expect(current?.staticValueJson).toBe(20)
    if (current === undefined) throw new Error('expected binding')
    doc.commitBindings(
      [{ ...current, staticValueJson: 30 }],
      `binding:${NODE.id}:anchorValues[0].value`,
    )

    doc.undo()
    expect(doc.bindings.value[0]?.staticValueJson).toBe(20)
    doc.undo()
    expect(doc.bindings.value[0]?.staticValueJson).toBe(10)
    doc.undo()
    expect(doc.bindings.value).toEqual([])
  })
})

/** 测试助手触发保存与错误回报行为。 */
describe('落库', () => {
  /** 验证保存调用页面保存入口并返回新版本。 */
  it('走页面现有的那条保存，并回落库后的行版本', async () => {
    const { harness } = setup()

    const got = await surface().run({
      call_id: 'c1',
      name: 'dashboard.save',
      arguments: {},
    })

    expect(harness.save).toHaveBeenCalledTimes(1)
    expect(got).toMatchObject({ ok: true, saved_version: 9 })
  })

  /** 验证存在版本冲突时优先报告重新加载提示。 */
  it('版本冲突优先提示重新加载', async () => {
    const { harness } = setup()
    harness.save.mockImplementation(() => {
      harness.saveError.value = '绑定的点位已失效'
      harness.conflict.value = '这张屏已被别人改过，请重新加载'
      return Promise.resolve(false)
    })

    await expect(
      surface().run({
        call_id: 'c1',
        name: 'dashboard.save',
        arguments: {},
      }),
    ).rejects.toThrow(/重新加载/)
  })

  /** 验证保存失败时透传页面错误原因。 */
  it('普通保存失败时报告页面给出的原因', async () => {
    const { harness } = setup()
    harness.save.mockImplementation(() => {
      harness.saveError.value = '绑定的点位已失效'
      return Promise.resolve(false)
    })

    await expect(
      surface().run({
        call_id: 'c1',
        name: 'dashboard.save',
        arguments: {},
      }),
    ).rejects.toThrow('绑定的点位已失效')
  })
})
