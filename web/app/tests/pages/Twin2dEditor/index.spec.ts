/** @fileoverview Twin2dEditor 页面骨架单元测试，验证三栏布局、取数状态、顶栏动作、画布与检查器装配、诊断、守卫与助手工作面契约。 */
import type {
  CollectPoint,
  DashboardNodePayload,
  DashboardPayload,
  Page,
} from '@dt/contracts'
import {
  TWIN_2D_BUILTIN_NODE_STYLES,
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  TWIN_2D_CONFIG_KEY,
  __resetTwin2dAssets,
  normalizeTwin2dConfig,
} from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { DtResizableLayout } from '@dt/ui'
import { flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, nextTick, ref, shallowRef } from 'vue'
import type { Ref } from 'vue'

const guard = vi.hoisted(() => ({
  leave: null as (() => Promise<boolean>) | null,
}))
const stub = vi.hoisted(() => ({ page: {} }))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useRoute: () => ({
    path: '/dashboards/d1/edit/twin-2d/n1',
    params: { dashboardId: 'd1', nodeId: 'n1' },
    query: {},
  }),
  onBeforeRouteLeave: (fn: () => Promise<boolean>) => {
    guard.leave = fn
  },
  onBeforeRouteUpdate: vi.fn(),
  RouterLink: { props: ['to'], template: '<a :href="to"><slot /></a>' },
}))

const toastSuccess = vi.fn()
const toastError = vi.fn()
const confirmAsk = vi.fn<() => Promise<boolean>>()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useToast: () => ({
      success: toastSuccess,
      error: toastError,
      info: vi.fn(),
      warning: vi.fn(),
    }),
    useConfirm: () => ({ ask: confirmAsk }),
  }
})

vi.mock('@/pages/Twin2dEditor/scripts/useTwin2dEditorPage', () => ({
  useTwin2dEditorPage: () => stub.page,
}))

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({ subscribe: () => () => undefined }),
}))

import * as collectApi from '@/api/collect'
import {
  __resetDashboardBootstrap,
  installDashboardModules,
} from '@/bootstrap/dashboard'
import AiDock from '@/components/ai/AiDock.vue'
import PointPickerDialog from '@/components/binding/PointPickerDialog.vue'
import { activeSurface } from '@/features/ai/surfaces'
import EditorStage from '@/pages/Twin2dEditor/components/EditorStage.vue'
import Twin2dStyleStudio from '@/pages/Twin2dEditor/components/Twin2dStyleStudio.vue'
import Twin2dBindingPane from '@/pages/Twin2dEditor/components/Twin2dBindingPane.vue'
import Twin2dInspector from '@/pages/Twin2dEditor/components/Twin2dInspector.vue'
import Twin2dRuntimePreview from '@/pages/Twin2dEditor/components/Twin2dRuntimePreview.vue'
import Twin2dEditor from '@/pages/Twin2dEditor/index.vue'
import type { Twin2dEditorSelection } from '@/pages/Twin2dEditor/scripts/editorSelection'
import { createTwin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import type { Twin2dDoc } from '@/pages/Twin2dEditor/scripts/twin2dDoc'
import type { Twin2dEditorPage } from '@/pages/Twin2dEditor/scripts/useTwin2dEditorPage'

// 含悬空样式引用节点的示例配置
const CONFIG: Twin2dConfig = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600, grid: 20 },
  nodes: [{ id: 'a', styleId: 'nope' }],
})

/** 构造示例大屏节点载荷。 */
function node(): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'twin-2d-view',
    x: 0,
    y: 0,
    w: 640,
    h: 360,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/** 构造示例大屏载荷。 */
function dashboard(): DashboardPayload {
  return {
    id: 'd1',
    projectId: 'p1',
    name: '一号屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 7,
    schemaVersion: 1,
    isPublic: false,
    chromeJson: {},
    themeJson: {},
    createdAt: '',
    updatedAt: '',
    nodes: [node()],
  }
}

/** 编辑器页面测试控制句柄接口。 */
interface Controls {
  doc: Ref<Twin2dDoc | null>
  loading: Ref<boolean>
  error: Ref<string | null>
  conflict: Ref<string | null>
  saving: Ref<boolean>
  saveError: Ref<string | null>
  save: ReturnType<typeof vi.fn<() => Promise<boolean>>>
  reload: ReturnType<typeof vi.fn<() => Promise<void>>>
  dispose: ReturnType<typeof vi.fn<() => void>>
  page: Twin2dEditorPage
}

/** 创建编辑器页面测试控制句柄。 */
function makeControls(): Controls {
  const doc = shallowRef<Twin2dDoc | null>(
    createTwin2dDoc({ config: CONFIG, bindings: [] }),
  )
  const loading = ref(false)
  const error = ref<string | null>(null)
  const conflict = ref<string | null>(null)
  const saving = ref(false)
  const saveError = ref<string | null>(null)
  const save = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true))
  const reload = vi.fn<() => Promise<void>>(() => Promise.resolve())
  const dispose = vi.fn<() => void>()
  const page: Twin2dEditorPage = {
    doc: computed(() => doc.value),
    dashboard: ref<DashboardPayload | null>(dashboard()),
    node: computed(() => node()),
    targetSize: computed(() => ({ width: 640, height: 360 })),
    loading,
    saving,
    error: computed(() => error.value),
    conflict,
    save,
    reload,
    saveError,
    dispose,
  }
  return {
    doc,
    loading,
    error,
    conflict,
    saving,
    saveError,
    save,
    reload,
    dispose,
    page,
  }
}

let controls = makeControls()

const mounted: ReturnType<typeof mount>[] = []

/** 挂载 Twin2dEditor 页面并登记用于用例结束后卸载。 */
function mountPage() {
  const wrapper = mount(Twin2dEditor, {
    global: { stubs: { Teleport: true } },
  })
  mounted.push(wrapper)
  return wrapper
}

/**
 * 获取画布层接收到的选中态对象。
 * @param wrapper 页面挂载封装
 */
function selectionOf(
  wrapper: ReturnType<typeof mountPage>,
): Twin2dEditorSelection {
  const given: unknown = wrapper.findComponent(EditorStage).props('selection')
  if (given === null || typeof given !== 'object') {
    throw new Error('画布层没拿到选中态')
  }
  return given as Twin2dEditorSelection
}

/**
 * 提交一次画布尺寸修改使文档处于未保存状态。
 * @param wrapper 页面挂载封装
 */
async function dirty(wrapper: ReturnType<typeof mountPage>): Promise<void> {
  const doc = controls.doc.value
  doc?.commit(normalizeTwin2dConfig({ canvas: { width: 900 } }))
  await nextTick()
  await wrapper.vm.$nextTick()
}

/** 派发 beforeunload 事件并检查是否被阻止。 */
function isBlocked(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

const NO_POINTS: Page<CollectPoint> = { items: [], total: 0, page: 1, size: 50 } // 空点位分页夹具

beforeEach(() => {
  setActivePinia(createPinia())
  vi.spyOn(collectApi, 'listPoints').mockResolvedValue(NO_POINTS)
  vi.spyOn(collectApi, 'listSources').mockResolvedValue({
    items: [],
    total: 0,
    page: 1,
    size: 200,
  })
  guard.leave = null
  controls = makeControls()
  stub.page = controls.page
  toastSuccess.mockReset()
  toastError.mockReset()
  confirmAsk.mockReset()
  confirmAsk.mockResolvedValue(false)
})

afterEach(async () => {
  while (mounted.length > 0) mounted.pop()?.unmount()
  vi.restoreAllMocks()
  await flushPromises()
})

/** 验证大纲、画布与检查器三栏布局骨架。 */
describe('三栏骨架', () => {
  /** 验证分隔布局绑定记忆键、窗格规格与分隔条数量。 */
  it('大纲、画布和检查器接到独立记忆尺寸的分隔布局', () => {
    const wrapper = mountPage()
    const layout = wrapper.findComponent(DtResizableLayout)

    expect(layout.props('storageKey')).toBe('dt.twin2d-editor.layout')
    expect(layout.props('panes')).toEqual([
      { id: 'outline', label: '大纲', size: 20, minSize: 180 },
      { id: 'stage', label: '画布', size: 55, minSize: 280 },
      { id: 'inspector', label: '检查器', size: 25, minSize: 240 },
    ])
    expect(wrapper.findAll('[role="separator"]')).toHaveLength(2)
  })

  /** 验证大纲、画布与检查器三个区域均已渲染。 */
  it('大纲、画布、检查器三栏都在', () => {
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="outline"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="inspector"]').exists()).toBe(true)
  })

  /** 验证大纲展示节点数量统计。 */
  it('大纲上写着四类实体各有几条', () => {
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="outline"]').text()).toContain('节点 1')
  })

  /** 验证画布区域展示画布坐标系尺寸与栅格步长。 */
  it('画布区写着这张图自己的坐标系', () => {
    const wrapper = mountPage()

    const text = wrapper.find('[data-test="canvas"]').text()
    expect(text).toContain('800 × 600')
    expect(text).toContain('栅格 20')
  })

  /** 验证检查器展示在大屏中的占位尺寸。 */
  it('检查器写着这块图在大屏上的占位', () => {
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="inspector"]').text()).toContain(
      '640 × 360',
    )
  })
})

/** 验证加载中、错误与空文档三种状态展示。 */
describe('取数三态', () => {
  /** 验证加载中隐藏三栏工作区。 */
  it('取数中先不画三栏', () => {
    controls.loading.value = true

    const wrapper = mountPage()

    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(false)
  })

  /** 验证加载出错时展示错误信息并隐藏三栏。 */
  it('出错时把话摆出来', () => {
    controls.error.value = '当前大屏中未找到指定节点，该节点可能已被删除。'

    const wrapper = mountPage()

    expect(wrapper.text()).toContain('未找到指定节点')
    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(false)
  })

  /** 验证点击重试按钮触发重新加载。 */
  it('出错时点重试重新取一次', async () => {
    controls.error.value = '加载失败'
    const wrapper = mountPage()

    const retry = wrapper
      .findAll('button')
      .find((item) => item.text().includes('重试'))
    await retry?.trigger('click')

    expect(controls.reload).toHaveBeenCalledTimes(1)
  })

  /** 验证文档为空时隐藏三栏工作区。 */
  it('文档还没读出来时也不画三栏', () => {
    controls.doc.value = null

    const wrapper = mountPage()

    expect(wrapper.find('[data-test="outline"]').exists()).toBe(false)
  })
})

/** 验证顶栏保存、撤销、重做与适应画布动作。 */
describe('顶栏动作', () => {
  /** 验证保存成功后弹出成功提示。 */
  it('保存成功弹一句成功', async () => {
    const wrapper = mountPage()
    await dirty(wrapper)

    await wrapper.find('[data-test="save"]').trigger('click')
    await flushPromises()

    expect(controls.save).toHaveBeenCalledTimes(1)
    expect(toastSuccess).toHaveBeenCalledWith('2D 孪生已保存')
  })

  /** 验证保存失败且无具体原因时弹出默认错误提示。 */
  it('保存失败弹一句可以照做的话', async () => {
    controls.save.mockResolvedValue(false)
    const wrapper = mountPage()
    await dirty(wrapper)

    await wrapper.find('[data-test="save"]').trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledWith('保存失败，请重试')
  })

  /** 验证保存失败时展示返回的具体原因并保留编辑界面。 */
  it('保存失败时把失败原因原样弹出来，编辑器留在原地', async () => {
    controls.save.mockImplementation(() => {
      controls.saveError.value = '服务暂时不可用'
      return Promise.resolve(false)
    })
    const wrapper = mountPage()
    await dirty(wrapper)

    await wrapper.find('[data-test="save"]').trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledWith('服务暂时不可用')
    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(true)
  })

  /** 验证保存进行中重复按下保存快捷键不触发额外请求或错误提示。 */
  it('保存还没结束时再按 ⌘S 不报失败，也不再发一次', async () => {
    controls.saving.value = true
    const wrapper = mountPage()
    await dirty(wrapper)

    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 's', ctrlKey: true }),
    )
    await flushPromises()

    expect(controls.save).not.toHaveBeenCalled()
    expect(toastError).not.toHaveBeenCalled()
  })

  /** 验证版本冲突时展示冲突提示文案。 */
  it('版本撞了就把冲突那句话原样弹出来', async () => {
    controls.save.mockImplementation(() => {
      controls.conflict.value = '这张大屏在别处被改过'
      return Promise.resolve(false)
    })
    const wrapper = mountPage()
    await dirty(wrapper)

    await wrapper.find('[data-test="save"]').trigger('click')
    await flushPromises()

    expect(toastError).toHaveBeenCalledWith('这张大屏在别处被改过')
  })

  /** 验证点击撤销回退上一版配置。 */
  it('撤销把配置退回上一帧', async () => {
    const wrapper = mountPage()
    await dirty(wrapper)

    await wrapper.find('[data-test="undo"]').trigger('click')

    expect(controls.doc.value?.config.value.canvas.width).toBe(800)
  })

  /** 验证点击重做恢复被撤销的配置。 */
  it('重做再把它推回去', async () => {
    const wrapper = mountPage()
    await dirty(wrapper)
    await wrapper.find('[data-test="undo"]').trigger('click')

    await wrapper.find('[data-test="redo"]').trigger('click')

    expect(controls.doc.value?.config.value.canvas.width).toBe(900)
  })

  /** 验证点击适应按钮递增取景请求计数。 */
  it('点适应把取景信号加一', async () => {
    const wrapper = mountPage()
    const before = wrapper.find('[data-test="canvas"]').attributes()

    await wrapper.find('[data-test="fit"]').trigger('click')

    expect(before['data-fit-request']).toBe('0')
    expect(
      wrapper.find('[data-test="canvas"]').attributes('data-fit-request'),
    ).toBe('1')
  })
})

/** 验证画布区域与文档态及选中态的接线行为。 */
describe('画布装配', () => {
  /** 验证画布区域挂载了画布宿主组件。 */
  it('画布那一栏里装着画布层', () => {
    const wrapper = mountPage()

    expect(
      wrapper.find('[data-test="canvas"] [data-test="canvas-host"]').exists(),
    ).toBe(true)
  })

  /** 验证画布变更事件写入文档撤销栈。 */
  it('画布上抛的整份配置落一步撤销', async () => {
    const wrapper = mountPage()

    wrapper
      .findComponent(EditorStage)
      .vm.$emit('change', normalizeTwin2dConfig({ canvas: { width: 640 } }))
    await nextTick()

    expect(controls.doc.value?.config.value.canvas.width).toBe(640)
    expect(controls.doc.value?.canUndo.value).toBe(true)
  })

  /** 验证选中实体被移除后自动清空选中态。 */
  it('实体没了之后选中里不再留着它', async () => {
    const wrapper = mountPage()
    const selection = selectionOf(wrapper)
    selection.select('nodes', 'a')

    wrapper
      .findComponent(EditorStage)
      .vm.$emit('change', normalizeTwin2dConfig({ canvas: { width: 640 } }))
    await nextTick()

    expect(selection.pick.value).toBeNull()
  })
})

/**
 * 获取右侧检查器当前展示的目标类型。
 * @param wrapper 页面挂载封装
 */
function inspectorKind(wrapper: ReturnType<typeof mountPage>): string {
  const host = wrapper.find(
    '[data-test="inspector"] [data-test="twin2d-inspector"]',
  )
  return host.attributes('data-kind') ?? ''
}

/**
 * 选中测试节点并等待右侧检查器更新。
 * @param wrapper 页面挂载封装
 */
async function pickTheNode(
  wrapper: ReturnType<typeof mountPage>,
): Promise<void> {
  selectionOf(wrapper).select('nodes', 'a')
  await nextTick()
  await wrapper.vm.$nextTick()
}

/** 读取当前文档中测试节点的显示名。 */
function labelNow(): string {
  return controls.doc.value?.config.value.nodes[0]?.label ?? ''
}

/** 验证右侧检查器与文档撤销合并的接线行为。 */
describe('检查器装配', () => {
  /** 验证无选中项时默认展示画布检查器。 */
  it('没选中时右栏是画布检查器', () => {
    const wrapper = mountPage()

    expect(inspectorKind(wrapper)).toBe('canvas')
  })

  /** 验证选中节点后切换为节点检查器。 */
  it('选中一个节点，右栏换成节点检查器', async () => {
    const wrapper = mountPage()

    await pickTheNode(wrapper)

    expect(inspectorKind(wrapper)).toBe('node')
    expect(wrapper.find('input[data-test="node-label"]').exists()).toBe(true)
  })

  /** 验证检查器单步改动写入文档撤销栈。 */
  it('检查器上抛的一次性改动落一步撤销', async () => {
    const wrapper = mountPage()

    await wrapper.find('[data-test="canvas-show-grid"]').trigger('click')

    expect(controls.doc.value?.config.value.canvas.showGrid).toBe(true)
    expect(controls.doc.value?.canUndo.value).toBe(true)
  })

  /** 验证连续输入合并为单帧撤销记录。 */
  it('显示名连敲五个字母，撤销栈只多一格', async () => {
    const wrapper = mountPage()
    await pickTheNode(wrapper)
    const box = wrapper.find('input[data-test="node-label"]')

    for (const text of ['电', '电阻', '电阻 ', '电阻 R', '电阻 R1']) {
      await box.setValue(text)
    }

    expect(labelNow()).toBe('电阻 R1')
    controls.doc.value?.undo()
    expect(labelNow()).toBe('')
    expect(controls.doc.value?.canUndo.value).toBe(false)
  })

  /** 验证失焦断开合并段落使后续输入单独记录。 */
  it('焦点离开输入框就断段，再敲另起一帧', async () => {
    const wrapper = mountPage()
    await pickTheNode(wrapper)
    const box = wrapper.find('input[data-test="node-label"]')

    await box.setValue('电')
    await box.trigger('focusout')
    await box.setValue('电阻')

    controls.doc.value?.undo()
    expect(labelNow()).toBe('电')
  })
})

/** 验证诊断面板展开收起、计数、丢弃项提示与定位跳转。 */
describe('诊断', () => {
  /** 验证展开与收起诊断面板保持画布实例不变。 */
  it('展开诊断增加上下分隔条并保留同一个画布实例', async () => {
    const wrapper = mountPage()
    const stage = wrapper.findComponent(EditorStage).element
    const layout = wrapper.findAllComponents(DtResizableLayout)[1]

    expect(layout?.props('direction')).toBe('vertical')
    expect(layout?.props('storageKey')).toBe('dt.twin2d-editor.diagnostics')
    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.findAll('[role="separator"]')).toHaveLength(3)
    expect(wrapper.findComponent(EditorStage).element === stage).toBe(true)
    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.findAll('[role="separator"]')).toHaveLength(2)
    expect(wrapper.findComponent(EditorStage).element === stage).toBe(true)
  })

  /** 验证顶栏按钮展示诊断问题总数。 */
  it('顶栏上写着问题条数', () => {
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="issues"]').text()).toContain('1')
  })

  /** 验证诊断面板默认折叠且点击后展开。 */
  it('默认收着，点一下才展开', async () => {
    const wrapper = mountPage()
    expect(wrapper.find('[data-test="diagnostics"]').exists()).toBe(false)

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.find('[data-test="diagnostics"]').text()).toContain('nope')
  })

  /** 验证再次点击诊断按钮收起面板。 */
  it('再点一下收回去', async () => {
    const wrapper = mountPage()
    await wrapper.find('[data-test="issues"]').trigger('click')

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.find('[data-test="diagnostics"]').exists()).toBe(false)
  })

  /** 验证诊断列表行数量与顶栏计数一致。 */
  it('清单条数与顶栏计数一致', async () => {
    const wrapper = mountPage()

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(
      wrapper.findAll(
        '[data-test="diagnostics"] [data-test="diagnostics-row"]',
      ),
    ).toHaveLength(1)
  })

  /** 验证载入阶段丢弃的条目展示在诊断清单中并提示后果。 */
  it('库里那份配置载入时丢掉的条目也列出来，并说清保存后就没了', async () => {
    stub.page = {
      ...controls.page,
      node: computed(() => ({
        ...node(),
        configJson: {
          [TWIN_2D_CONFIG_KEY]: {
            nodes: [{ id: 'a', styleId: 'nope' }, { styleId: 'nope' }],
          },
        },
      })),
    }
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="issues"]').text()).toContain('2')
    await wrapper.find('[data-test="issues"]').trigger('click')

    const dropped = wrapper.findAll('[data-code="dropped-node"]')
    expect(dropped).toHaveLength(1)
    expect(dropped[0]?.text()).toContain('保存后')
  })

  /** 验证点击诊断条目跳转并选中对应实体。 */
  it('点一条就跳到出问题的那个实体', async () => {
    const wrapper = mountPage()
    await wrapper.find('[data-test="issues"]').trigger('click')

    await wrapper.find('[data-test="diagnostics-row"]').trigger('click')

    expect(selectionOf(wrapper).pick.value).toEqual({
      kind: 'nodes',
      ids: ['a'],
    })
  })
})

/** 验证素材解析未就绪时的诊断上报与计数行为。 */
describe('素材解析没装配', () => {
  beforeEach(() => {
    __resetTwin2dAssets()
  })

  afterEach(() => {
    __resetDashboardBootstrap()
    installDashboardModules()
  })

  /** 验证未装配素材解析服务时在诊断中显示提示。 */
  it('诊断里点名，而不是让图标与底图悄悄消失', async () => {
    const wrapper = mountPage()

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.find('[data-test="setup-issue"]').text()).toContain(
      '素材解析服务尚未就绪',
    )
  })

  /** 验证顶栏问题计数包含未装配素材解析提示。 */
  it('顶栏那个计数也算上它，否则没人会想到去展开诊断', () => {
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="issues"]').text()).toContain('2')
  })

  /** 验证装配完成后不展示素材解析异常提示。 */
  it('装配齐了就一条都不摆', async () => {
    __resetDashboardBootstrap()
    installDashboardModules()
    const wrapper = mountPage()

    await wrapper.find('[data-test="issues"]').trigger('click')

    expect(wrapper.find('[data-test="setup-issue"]').exists()).toBe(false)
  })
})

/** 验证版本冲突提示与重新加载动作。 */
describe('版本冲突出口', () => {
  /** 验证出现版本冲突时展示重新加载入口。 */
  it('冲突时摆出重新加载入口', async () => {
    const wrapper = mountPage()
    expect(wrapper.find('[data-test="conflict"]').exists()).toBe(false)

    controls.conflict.value = '这张大屏在别处被改过'
    await nextTick()

    expect(wrapper.find('[data-test="conflict"]').text()).toContain(
      '别处被改过',
    )
  })

  /** 验证点击重新加载先经二次确认，取消保留草稿，确认后触发重新拉取数据。 */
  it('点重新加载先经二次确认，取消保留草稿，确认后整份重取', async () => {
    const wrapper = mountPage()
    controls.conflict.value = '这张大屏在别处被改过'
    await nextTick()

    confirmAsk.mockResolvedValueOnce(false)
    await wrapper.find('[data-test="conflict-reload"]').trigger('click')
    await flushPromises()
    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(controls.reload).not.toHaveBeenCalled()

    confirmAsk.mockResolvedValueOnce(true)
    await wrapper.find('[data-test="conflict-reload"]').trigger('click')
    await flushPromises()
    expect(confirmAsk).toHaveBeenCalledTimes(2)
    expect(controls.reload).toHaveBeenCalledTimes(1)
  })
})

/** 验证站内路由与关闭标签页两道未保存守卫。 */
describe('未保存守卫', () => {
  /** 验证文档未修改时允许站内路由离开。 */
  it('干净时站内跳转直接放行', async () => {
    mountPage()

    expect(await guard.leave?.()).toBe(true)
    expect(confirmAsk).not.toHaveBeenCalled()
  })

  /** 验证文档脏状态下取消确认会阻止站内路由离开。 */
  it('脏着时站内跳转先问一句，用户点取消就留在这一页', async () => {
    const wrapper = mountPage()
    await dirty(wrapper)

    const allowed = await guard.leave?.()

    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(allowed).toBe(false)
  })

  /** 验证文档脏状态下阻止关闭标签页。 */
  it('脏着时关标签页也被拦下', async () => {
    const wrapper = mountPage()

    await dirty(wrapper)

    expect(isBlocked()).toBe(true)
  })

  /** 验证文档未修改时不阻止关闭标签页。 */
  it('干净时不拦关页，页面才进得了 bfcache', () => {
    mountPage()

    expect(isBlocked()).toBe(false)
  })
})

/**
 * 创建带指定属性的按钮并聚焦。
 * @param attrs 需要附加的元素属性
 */
function focusOn(attrs: Readonly<Record<string, string>>): HTMLElement {
  const host = document.createElement('button')
  for (const [key, value] of Object.entries(attrs))
    host.setAttribute(key, value)
  document.body.appendChild(host)
  host.focus()
  return host
}

/** 派发一次右方向键按键事件。 */
function pressArrow(): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', {
      key: 'ArrowRight',
      bubbles: true,
      cancelable: true,
    }),
  )
}

/** 读取当前文档中测试节点的横坐标。 */
function xNow(): number {
  return controls.doc.value?.config.value.nodes[0]?.x ?? -1
}

/**
 * 选中测试节点并等待选中态生效。
 * @param wrapper 页面挂载封装
 */
async function pickNodeA(wrapper: ReturnType<typeof mountPage>): Promise<void> {
  selectionOf(wrapper).select('nodes', 'a')
  await nextTick()
}

/**
 * 派发一次删除键按键事件。
 * @param key 按键名称
 */
function pressKey(key: string): void {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }),
  )
}

/**
 * 从样式库打开带预览的样式编辑面。
 * @param wrapper 页面挂载封装
 */
async function openStyleWizard(
  wrapper: ReturnType<typeof mountPage>,
): Promise<void> {
  await wrapper.find('[data-test="open-style-library"]').trigger('click')
  await wrapper
    .findAll('[data-test^="style-lib-edit-styles:"]')[0]
    ?.trigger('click')
  await nextTick()
}

/** 验证样式编辑面打开期间屏蔽画布键盘手势。 */
describe('编辑面开着时画布手势整体让位', () => {
  /** 验证编辑面打开时方向键不微调选中节点。 */
  it('编辑面开着，方向键不 nudge 画布上选中的节点', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = xNow()

    await openStyleWizard(wrapper)
    pressArrow()
    await nextTick()

    expect(xNow()).toBe(before)
  })

  /** 验证编辑面打开时删除键不删除选中节点。 */
  it('编辑面开着，Delete 不删画布上选中的节点', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = controls.doc.value?.config.value.nodes.length ?? 0

    await openStyleWizard(wrapper)
    pressKey('Delete')
    await nextTick()

    expect(controls.doc.value?.config.value.nodes.length).toBe(before)
  })

  /** 验证关闭编辑面后画布键盘手势恢复生效。 */
  it('编辑面关掉之后手势又回来', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    await openStyleWizard(wrapper)
    const before = xNow()

    wrapper.getComponent(Twin2dStyleStudio).vm.$emit('close')
    await nextTick()
    pressArrow()
    await nextTick()

    expect(xNow()).not.toBe(before)
  })

  /** 验证从调色板进入全宽样式工作台并可关闭返回画布。 */
  it('页内全宽样式工作台可从调色板快速进入，且主画布卸载避免图标 sprite 重号', async () => {
    const wrapper = mountPage()

    await wrapper.findAll('[data-test^="palette-edit-"]')[0]?.trigger('click')
    await nextTick()

    expect(wrapper.find('[data-test="style-studio"]').exists()).toBe(true)
    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(false)

    await wrapper.find('[data-test="style-studio-close"]').trigger('click')
    await nextTick()

    expect(wrapper.find('[data-test="style-studio"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(true)
  })
})

/** 验证焦点位于表单或弹窗元素时画布键盘手势让位。 */
describe('键盘手势让位表单', () => {
  /** 验证焦点位于下拉触发器时方向键不移动节点。 */
  it('焦点在下拉触发器上按方向键，节点一步不动', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = xNow()
    const box = focusOn({ role: 'combobox' })

    pressArrow()
    await nextTick()

    expect(xNow()).toBe(before)
    expect(controls.doc.value?.canUndo.value).toBe(false)
    box.remove()
  })

  /** 验证焦点位于输入框时方向键不移动节点。 */
  it('焦点在输入框里按方向键也一步不动', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = xNow()
    const field = document.createElement('input')
    document.body.appendChild(field)
    field.focus()

    pressArrow()
    await nextTick()

    expect(xNow()).toBe(before)
    field.remove()
  })

  /** 验证焦点位于弹窗内按钮时方向键不移动节点。 */
  it('焦点在弹窗里的普通按钮上也让位', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = xNow()
    const dialog = document.createElement('div')
    dialog.setAttribute('role', 'dialog')
    const inside = document.createElement('button')
    dialog.appendChild(inside)
    document.body.appendChild(dialog)
    inside.focus()

    pressArrow()
    await nextTick()

    expect(xNow()).toBe(before)
    dialog.remove()
  })

  /** 验证焦点位于画布时方向键按栅格步长移动节点。 */
  it('焦点在画布上按方向键，节点真的动了', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = xNow()
    const stage = focusOn({ 'data-test': 'plain-canvas-host' })

    pressArrow()
    await nextTick()

    expect(xNow()).toBe(before + CONFIG.canvas.grid)
    expect(controls.doc.value?.canUndo.value).toBe(true)
    stage.remove()
  })

  /** 验证页面卸载时移除全局键盘事件监听。 */
  it('走的时候把 window 上那道监听摘干净', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    const before = xNow()

    wrapper.unmount()
    pressArrow()

    expect(xNow()).toBe(before)
  })
})

/** 验证左侧大纲与节点调色板装配契约。 */
describe('左栏装配', () => {
  /** 验证左栏同时挂载大纲与节点调色板。 */
  it('大纲与调色板都在左栏里', () => {
    const wrapper = mountPage()

    const left = wrapper.find('[data-test="outline"]')
    expect(left.find('[data-test="twin2d-outline"]').exists()).toBe(true)
    expect(left.find('[data-test="node-palette"]').exists()).toBe(true)
  })

  /** 验证点击调色板项在画布中央对齐网格添加新节点。 */
  it('点调色板上的一项就往画布中央加一个节点', async () => {
    const wrapper = mountPage()
    const item = wrapper.findAll('[data-test^="palette-item-"]')[0]

    await item?.trigger('click')

    const nodes = controls.doc.value?.config.value.nodes ?? []
    expect(nodes).toHaveLength(2)
    const added = nodes[1]
    const size = TWIN_2D_BUILTIN_NODE_STYLE_MAP.get(added?.styleId ?? '')?.size
    if (added === undefined || size === undefined) throw new Error('没加上')
    const { width, height, grid } = CONFIG.canvas
    expect(Math.abs(added.x + size.w / 2 - width / 2)).toBeLessThanOrEqual(
      grid / 2,
    )
    expect(Math.abs(added.y + size.h / 2 - height / 2)).toBeLessThanOrEqual(
      grid / 2,
    )
    expect([added.x % grid, added.y % grid]).toEqual([0, 0])
  })

  /** 验证大纲触发的配置修改记入撤销栈。 */
  it('大纲改出来的整份配置落一步撤销', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)

    await wrapper.find('[data-test="outline-remove-nodes"]').trigger('click')

    expect(controls.doc.value?.config.value.nodes).toHaveLength(0)
    expect(controls.doc.value?.canUndo.value).toBe(true)
  })
})

/** 验证样式库抽屉开合与样式焦点切换契约。 */
describe('样式库抽屉', () => {
  /** 验证样式库抽屉默认收起且点击后展开。 */
  it('默认收着，点一下才开', async () => {
    const wrapper = mountPage()
    expect(wrapper.find('[data-test="style-lib-rows"]').exists()).toBe(false)

    await wrapper.find('[data-test="open-style-library"]').trigger('click')

    expect(wrapper.find('[data-test="style-lib-rows"]').exists()).toBe(true)
  })

  /** 验证从样式库选择样式后切换到样式检查面并收起抽屉。 */
  it('在库里点一份样式，右栏换成样式面、抽屉让开', async () => {
    const wrapper = mountPage()
    await wrapper.find('[data-test="open-style-library"]').trigger('click')

    const row = wrapper.findAll('[data-test^="style-lib-open-styles:"]')[0]
    await row?.trigger('click')

    expect(inspectorKind(wrapper)).toBe('style')
    expect(wrapper.find('[data-test="style-lib-rows"]').exists()).toBe(false)
  })

  /** 验证退出样式编辑后右栏回到画布检查器。 */
  it('退出样式编辑之后右栏回到画布那一段', async () => {
    const wrapper = mountPage()
    selectionOf(wrapper).focusStyle('styles', 'nope')
    await nextTick()

    await wrapper.find('[data-test="close-style-focus"]').trigger('click')

    expect(inspectorKind(wrapper)).toBe('canvas')
  })

  /** 验证编辑未覆盖的内置样式时修改其他配置不关闭样式焦点。 */
  it('编着一份没覆盖过的内置样式时，改别处不把它关掉', async () => {
    const wrapper = mountPage()
    const selection = selectionOf(wrapper)
    const builtin = TWIN_2D_BUILTIN_NODE_STYLES[0]?.id ?? ''
    selection.focusStyle('styles', builtin)
    await nextTick()

    await dirty(wrapper)

    expect(selection.styleFocus.value).toEqual({ kind: 'styles', id: builtin })
  })

  /** 验证切换编辑的样式时清空当前图元选中态。 */
  it('换一份样式就把图元选中清掉', async () => {
    const wrapper = mountPage()
    const selection = selectionOf(wrapper)
    selection.focusStyle('styles', 'one')
    await nextTick()
    wrapper.findComponent(Twin2dInspector).vm.$emit('pickPrim', 'p1')
    await nextTick()
    expect(wrapper.findComponent(Twin2dInspector).props('selectedPrim')).toBe(
      'p1',
    )

    selection.focusStyle('styles', 'two')
    await nextTick()

    expect(wrapper.findComponent(Twin2dInspector).props('selectedPrim')).toBe(
      '',
    )
  })
})

/** 验证页面卸载时的资源清理行为。 */
describe('卸载', () => {
  /** 验证卸载时调用页面控制器的 dispose 方法。 */
  it('走的时候掐掉在途请求', () => {
    const wrapper = mountPage()

    wrapper.unmount()

    expect(controls.dispose).toHaveBeenCalledTimes(1)
  })
})

/**
 * 切换到右栏指定页签。
 * @param wrapper 页面挂载封装
 * @param label 页签文案
 */
async function switchPane(
  wrapper: ReturnType<typeof mountPage>,
  label: string,
): Promise<void> {
  const tab = wrapper
    .get('[data-test="right-pane-tabs"]')
    .findAll('button')
    .find((item) => item.text() === label)
  await tab?.trigger('click')
}

/**
 * 判断右栏指定面板当前是否处于显示状态。
 * @param wrapper 页面挂载封装
 * @param testId 面板根元素的 data-test 标识
 */
function isPaneShown(
  wrapper: ReturnType<typeof mountPage>,
  testId: string,
): boolean {
  const pane = wrapper.find(`[data-test="${testId}"]`)
  const style = pane.exists()
    ? (pane.attributes('style') ?? '')
    : 'display: none'
  return !style.includes('display: none')
}

/** 验证右栏属性页与绑定页切换及状态保持契约。 */
describe('右栏两页', () => {
  /** 验证右栏默认显示属性页并隐藏绑定页。 */
  it('缺省停在属性页，绑定页收着', () => {
    const wrapper = mountPage()

    expect(isPaneShown(wrapper, 'twin2d-inspector')).toBe(true)
    expect(isPaneShown(wrapper, 'twin2d-binding-pane')).toBe(false)
  })

  /** 验证切换至绑定页后显示绑定页并隐藏属性页。 */
  it('切到绑定页，属性页让开', async () => {
    const wrapper = mountPage()

    await switchPane(wrapper, '绑定')

    expect(isPaneShown(wrapper, 'twin2d-binding-pane')).toBe(true)
    expect(isPaneShown(wrapper, 'twin2d-inspector')).toBe(false)
  })

  /** 验证切换画布选中实体时保持停留在绑定页。 */
  it('换选中不会把人从绑定页踢回属性页', async () => {
    const wrapper = mountPage()
    await switchPane(wrapper, '绑定')

    await pickTheNode(wrapper)

    expect(isPaneShown(wrapper, 'twin2d-binding-pane')).toBe(true)
  })

  /** 验证在属性页与绑定页间往返切换保留绑定页筛选状态。 */
  it('切回属性页再回来，绑定页上的取舍还在', async () => {
    const wrapper = mountPage()
    await pickTheNode(wrapper)
    await switchPane(wrapper, '绑定')
    await wrapper.find('[data-test="binding-show-all"]').trigger('click')

    await switchPane(wrapper, '属性')
    await switchPane(wrapper, '绑定')

    expect(wrapper.find('[data-test="binding-show-all"]').exists()).toBe(false)
  })

  /** 验证绑定页与属性页共享同一当前选中实体。 */
  it('两页拿的是同一条选中', async () => {
    const wrapper = mountPage()
    await pickTheNode(wrapper)

    await switchPane(wrapper, '绑定')

    expect(wrapper.findComponent(Twin2dBindingPane).props('selection')).toEqual(
      { kind: 'nodes', id: 'a' },
    )
  })
})

/** 验证绑定面板与点位选择弹窗及文档态的接线契约。 */
describe('绑定装配', () => {
  /** 验证绑定页发起选点时打开点位选择弹窗并传入字段键。 */
  it('绑定页要求挑点位时把弹窗开起来', async () => {
    const wrapper = mountPage()
    await switchPane(wrapper, '绑定')

    wrapper
      .findComponent(Twin2dBindingPane)
      .vm.$emit('pick', 'nodeValues[0].value')
    await nextTick()

    expect(wrapper.findComponent(PointPickerDialog).props('fieldKey')).toBe(
      'nodeValues[0].value',
    )
  })

  /** 验证点位选择弹窗展示当前绑定行的实体名称。 */
  it('挑点弹窗的副标题是正在绑的那一行的名字', async () => {
    const wrapper = mountPage()
    await switchPane(wrapper, '绑定')

    wrapper
      .findComponent(Twin2dBindingPane)
      .vm.$emit('pick', 'nodeStatus[0].status')
    await nextTick()

    expect(wrapper.findComponent(PointPickerDialog).props('label')).toBe('a')
  })

  /** 验证绑定页新增绑定后写入文档态绑定列表。 */
  it('绑定页写出去的那一条落进文档态', async () => {
    const wrapper = mountPage()
    await switchPane(wrapper, '绑定')

    wrapper.findComponent(Twin2dBindingPane).vm.$emit('bind', 'nodeStatus[0]')
    await nextTick()

    expect(controls.doc.value?.bindings.value).toHaveLength(1)
    expect(controls.doc.value?.bindings.value[0]?.fieldKey).toBe(
      'nodeStatus[0]',
    )
  })

  /** 验证绑定页接收包含未保存草稿在内的绑定列表。 */
  it('绑定页拿到的是含草稿的那一份，不是节点上存量的', async () => {
    const wrapper = mountPage()
    await switchPane(wrapper, '绑定')
    wrapper.findComponent(Twin2dBindingPane).vm.$emit('bind', 'nodeStatus[0]')
    await nextTick()

    const given: unknown = wrapper
      .findComponent(Twin2dBindingPane)
      .props('bindings')

    expect(Array.isArray(given) ? given : []).toHaveLength(1)
  })
})

/** 验证画中画运行时预览的外壳、草稿同步与实时数据接线。 */
describe('画中画预览', () => {
  /** 验证预览窗口同步所属大屏外观配置。 */
  it('打开预览后读取所属大屏外观，切换设置时即时更新', async () => {
    const doc = dashboard()
    controls.page.dashboard.value = {
      ...doc,
      themeJson: { __base: 'cockpit-glass', __background: 'mesh-dots' },
      chromeJson: { card: { borderStyle: 'glass' } },
    }
    const wrapper = mountPage()
    await wrapper.get('[data-test="open-preview"]').trigger('click')
    const stage = wrapper.get('.twin2d-preview__stage')
    expect(stage.attributes('data-dashboard-background')).toBe('mesh-dots')
    expect(stage.get('.dt-module').classes()).toContain('dt-card-border--glass')
    controls.page.dashboard.value = doc
    await nextTick()
    expect(stage.attributes('data-dashboard-background')).toBeUndefined()
    expect(stage.get('.dt-module').classes()).not.toContain(
      'dt-card-border--glass',
    )
  })

  /** 验证预览触发入口挂载在画布容器内。 */
  it('钉在画布那一栏上，诊断展开时不会被它压住', () => {
    const wrapper = mountPage()

    expect(
      wrapper.find('[data-test="canvas"] [data-test="open-preview"]').exists(),
    ).toBe(true)
  })

  /** 验证预览组件实时接收内存中的最新草稿配置。 */
  it('喂给预览的是内存里的草稿与这个节点', async () => {
    const wrapper = mountPage()
    const preview = wrapper.findComponent(Twin2dRuntimePreview)
    const before: unknown = preview.props('config')
    expect(before).toBe(controls.doc.value?.config.value)

    await dirty(wrapper)

    expect(preview.props('config')).toBe(controls.doc.value?.config.value)
  })

  /** 验证预览组件接收包含草稿的绑定列表。 */
  it('预览拿的是含草稿的那一份绑定', async () => {
    const wrapper = mountPage()
    await switchPane(wrapper, '绑定')
    wrapper.findComponent(Twin2dBindingPane).vm.$emit('bind', 'nodeStatus[0]')
    await nextTick()

    const given: unknown = wrapper
      .findComponent(Twin2dRuntimePreview)
      .props('bindings')

    expect(Array.isArray(given) ? given : []).toHaveLength(1)
  })
})

/** 验证 AI 助手工作面注册、工具清单与实时缓存共享。 */
describe('助手工作面', () => {
  /** 验证页面挂载后注册 twin2d-editor 工作面。 */
  it('挂上就登记这一页的工作面', () => {
    mountPage()

    expect(activeSurface()?.kind).toBe('twin2d-editor')
  })

  /** 验证注册的工作面工具不包含截图工具。 */
  it('摆出来的工具里没有截图', () => {
    mountPage()

    expect(activeSurface()?.tools).not.toContain('dashboard.capture')
  })

  /** 验证页面渲染助手浮层组件。 */
  it('助手浮层挂在页面上', () => {
    const wrapper = mountPage()

    expect(wrapper.findComponent(AiDock).exists()).toBe(true)
  })

  /** 验证画中画预览复用页面装配的实时快照读数对象。 */
  it('画中画拿到的实时读数是页面装配的那一份', () => {
    const wrapper = mountPage()

    const given: unknown = wrapper
      .findComponent(Twin2dRuntimePreview)
      .props('live')

    expect(given).toHaveProperty('read')
  })
})

/**
 * 提取图元树上各行的图元标识列表。
 * @param wrapper 页面挂载封装
 */
function primIdsOn(wrapper: ReturnType<typeof mountPage>): string[] {
  return wrapper
    .findAll('[data-test^="prim-pick-"]')
    .map((item) =>
      (item.attributes('data-test') ?? '').slice('prim-pick-'.length),
    )
}

/**
 * 打开样式库中的首个内置样式以展示其图元树。
 * @param wrapper 页面挂载封装
 */
async function openFirstStyle(
  wrapper: ReturnType<typeof mountPage>,
): Promise<void> {
  await wrapper.find('[data-test="open-style-library"]').trigger('click')
  await wrapper
    .findAll('[data-test^="style-lib-open-styles:"]')[0]
    ?.trigger('click')
}

/** 验证样式图元复制粘贴交互契约。 */
describe('图元剪贴板', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  /** 验证复制粘贴图元后新增不重名副本。 */
  it('复制一枚再粘一份，树上多一枚且 id 不撞', async () => {
    const wrapper = mountPage()
    await openFirstStyle(wrapper)
    const before = primIdsOn(wrapper)
    await wrapper
      .find(`[data-test="prim-pick-${before[0] ?? ''}"]`)
      .trigger('click')

    await wrapper.find('[data-test="prim-clip-copy"]').trigger('click')
    await wrapper.find('[data-test="prim-clip-paste"]').trigger('click')

    const after = primIdsOn(wrapper)
    expect(after.length).toBeGreaterThan(before.length)
    expect(new Set(after).size).toBe(after.length)
  })

  /** 验证粘贴图元后自动选中新生成的副本。 */
  it('粘完选中转到副本上，接着就能改它', async () => {
    const wrapper = mountPage()
    await openFirstStyle(wrapper)
    const before = primIdsOn(wrapper)
    await wrapper
      .find(`[data-test="prim-pick-${before[0] ?? ''}"]`)
      .trigger('click')
    await wrapper.find('[data-test="prim-clip-copy"]').trigger('click')

    await wrapper.find('[data-test="prim-clip-paste"]').trigger('click')

    const picked = wrapper.findComponent(Twin2dInspector).props('selectedPrim')
    expect(before).not.toContain(picked)
    expect(primIdsOn(wrapper)).toContain(picked)
  })

  /** 验证未选中图元时禁用复制按钮。 */
  it('一枚都没选时复制那一枚键按不下去', async () => {
    const wrapper = mountPage()

    await openFirstStyle(wrapper)

    expect(
      wrapper.find('[data-test="prim-clip-copy"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证在样式工作台中粘贴实体剪贴板不会向隐藏主画布静默粘贴节点。 */
  it('样式工作台中剪贴板含画布实体时按粘贴不会向隐藏主画布复制节点', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()

    await wrapper.findAll('[data-test^="palette-edit-"]')[0]?.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-test="style-studio"]').exists()).toBe(true)
    expect(controls.doc.value?.config.value.nodes).toHaveLength(1)
    expect(controls.doc.value?.canUndo.value).toBe(false)

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    await wrapper.find('[data-test="prim-clip-paste"]').trigger('click')
    await nextTick()

    expect(controls.doc.value?.config.value.nodes).toHaveLength(1)
    expect(controls.doc.value?.canUndo.value).toBe(false)
  })

  /** 验证在样式工作台根节点按复制不会以隐藏画布实体覆盖图元剪贴板。 */
  it('样式工作台选中根节点时按复制不会覆盖已复制的图元剪贴板', async () => {
    const wrapper = mountPage()
    await pickNodeA(wrapper)
    await wrapper.findAll('[data-test^="palette-edit-"]')[0]?.trigger('click')
    await nextTick()

    const before = primIdsOn(wrapper)
    await wrapper
      .find(`[data-test="prim-pick-${before[0] ?? ''}"]`)
      .trigger('click')
    await nextTick()
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()

    await wrapper.find('[data-test="studio-pick-root"]').trigger('click')
    await nextTick()
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()

    expect(controls.doc.value?.config.value.nodes).toHaveLength(1)
    expect(primIdsOn(wrapper).length).toBeGreaterThan(before.length)
  })

  /** 验证在样式工作台中撤销并重做越过新建样式后图元复制与粘贴仍可正常工作。 */
  it('样式工作台撤销并重做越过自定义样式创建后仍可正常复制粘贴图元', async () => {
    const wrapper = mountPage()
    const selection = selectionOf(wrapper)
    await pickNodeA(wrapper)

    await wrapper.find('[data-test="open-style-library"]').trigger('click')
    await wrapper
      .findAll('[data-test^="style-lib-copy-styles:"]')[0]
      ?.trigger('click')
    await nextTick()
    expect(wrapper.find('[data-test="style-studio"]').exists()).toBe(true)

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(wrapper.find('[data-test="style-studio-empty"]').exists()).toBe(true)
    expect(selection.styleFocus.value).toBeNull()

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'z',
        ctrlKey: true,
        shiftKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    expect(wrapper.find('[data-test="style-studio-empty"]').exists()).toBe(
      false,
    )
    const restoredId =
      wrapper.find('[data-test="style-studio"]').attributes('data-style-id') ??
      ''
    expect(selection.styleFocus.value).toEqual({
      kind: 'styles',
      id: restoredId,
    })

    const before = primIdsOn(wrapper)
    /** 读取当前样式的顶层图元数量。 */
    const primsInStyle = (): number =>
      controls.doc.value?.config.value.styles.find(
        (item) => item.id === restoredId,
      )?.prims.length ?? 0
    const topBefore = primsInStyle()
    expect(before.length).toBeGreaterThan(0)
    await wrapper
      .find(`[data-test="prim-pick-${before[0] ?? ''}"]`)
      .trigger('click')
    await nextTick()
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'c',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'v',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()

    const afterPaste = primIdsOn(wrapper)
    expect(controls.doc.value?.config.value.nodes).toHaveLength(1)
    expect(primsInStyle()).toBe(topBefore + 1)
    expect(afterPaste.length).toBeGreaterThan(before.length)

    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'd',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      }),
    )
    await nextTick()

    expect(controls.doc.value?.config.value.nodes).toHaveLength(1)
    expect(primsInStyle()).toBe(topBefore + 2)
    expect(primIdsOn(wrapper).length).toBeGreaterThan(afterPaste.length)
  })

  /** 验证在连线样式工作台中撤销并重做越过新建连线样式后恢复样式焦点。 */
  it('连线样式工作台撤销并重做越过自定义连线样式创建后自动恢复样式焦点', async () => {
    const wrapper = mountPage()
    const selection = selectionOf(wrapper)

    await wrapper.find('[data-test="open-style-library"]').trigger('click')
    await wrapper.find('[data-test="style-lib-add-edge"]').trigger('click')
    await nextTick()
    const createdId = controls.doc.value?.config.value.edgeStyles.at(-1)?.id
    expect(createdId).toBeTruthy()
    await wrapper.find('[data-test="open-style-library"]').trigger('click')
    await wrapper
      .find(`[data-test="style-lib-edit-edge-${createdId ?? ''}"]`)
      .trigger('click')
    await nextTick()
    expect(wrapper.find('[data-test="edge-style-studio"]').exists()).toBe(true)

    controls.doc.value?.undo()
    await nextTick()
    expect(wrapper.find('[data-test="edge-studio-empty"]').exists()).toBe(true)
    expect(selection.styleFocus.value).toBeNull()
    controls.doc.value?.redo()
    await nextTick()
    expect(wrapper.find('[data-test="edge-studio-empty"]').exists()).toBe(false)
    expect(selection.styleFocus.value).toEqual({
      kind: 'edgeStyles',
      id: createdId,
    })

    await wrapper.find('[data-test="edge-studio-close"]').trigger('click')
    await nextTick()
    expect(wrapper.find('[data-test="canvas"]').exists()).toBe(true)
    expect(selection.styleFocus.value).toBeNull()
  })
})

/** 验证画布尺寸按大屏格子一比一对齐功能。 */
describe('按大屏格子对齐', () => {
  const DESIGN = { width: 614, height: 346 }

  /** 验证尺寸不一致时顶栏与画布读数均展示上屏倍率。 */
  it('对不上时顶栏与画布读数都照实写出上屏倍率', () => {
    const wrapper = mountPage()

    expect(wrapper.find('[data-test="align-cell"]').text()).toContain('上屏后')
    expect(wrapper.find('[data-test="canvas-readout"]').text()).toContain(
      '上屏后',
    )
  })

  /** 验证点击对齐按钮将画布设为目标设计尺寸并记录撤销。 */
  it('点一下把画布设成 1:1 的设计尺寸，并落一步撤销', async () => {
    const wrapper = mountPage()

    await wrapper.find('[data-test="align-cell"]').trigger('click')

    const canvas = controls.doc.value?.config.value.canvas
    expect({ width: canvas?.width, height: canvas?.height }).toEqual(DESIGN)
    expect(controls.doc.value?.canUndo.value).toBe(true)
  })

  /** 验证对齐操作仅修改画布尺寸而不改变节点坐标。 */
  it('对齐只改画布尺寸，节点坐标一个都不动', async () => {
    const wrapper = mountPage()
    const before = controls.doc.value?.config.value.nodes[0]

    await wrapper.find('[data-test="align-cell"]').trigger('click')

    expect(controls.doc.value?.config.value.nodes[0]).toEqual(before)
  })

  /** 验证对齐完成后禁用按钮并显示一比一状态读数。 */
  it('对齐之后那一枚禁用，读数改口说 1:1', async () => {
    const wrapper = mountPage()

    await wrapper.find('[data-test="align-cell"]').trigger('click')
    await nextTick()

    const button = wrapper.find('[data-test="align-cell"]')
    expect(button.attributes('disabled')).toBeDefined()
    expect(button.text()).toBe('1:1')
    expect(wrapper.find('[data-test="canvas-readout"]').text()).toContain(
      '1:1 与大屏一致',
    )
  })
})
