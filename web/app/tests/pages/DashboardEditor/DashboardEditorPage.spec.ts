/**
 * @fileoverview 大屏编辑器页面装配契约：工具栏、三栏事件转发、重新加载确认、离线绑定与浮层接线。
 */
import { createPinia, setActivePinia } from 'pinia'
import { defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DashboardPayload } from '@dt/contracts'
import type * as DtUi from '@dt/ui'

const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn() }
const confirm = { ask: vi.fn<() => Promise<boolean>>() }

vi.mock('@dt/ui', async (importOriginal) => {
  const actual = await importOriginal<typeof DtUi>()
  return {
    ...actual,
    useToast: () => toast,
    useConfirm: () => confirm,
  }
})

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { dashboardId: 'dash-1' } }),
}))

vi.mock('@/bootstrap/dashboard', () => ({
  installDashboardModules: vi.fn(),
}))

// 测试用大屏载荷
const DASHBOARD: DashboardPayload = {
  id: 'dash-1',
  projectId: 'proj-1',
  name: '冷站总览',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  schemaVersion: 2,
  rowVersion: 1,
  isPublic: false,
  chromeJson: {},
  themeJson: {},
  nodes: [],
  createdAt: '',
  updatedAt: '',
}

const disposeMock = vi.fn()
const reloadEditingMock = vi.fn()
const confirmReloadMock = vi.fn<() => Promise<boolean>>()

vi.mock('@/composables/useDashboardDoc', () => ({
  useDashboardDoc: () => ({
    dashboard: ref<DashboardPayload | null>(DASHBOARD),
    loading: ref(false),
    error: ref<string | null>(null),
    saving: ref(false),
    conflict: ref<string | null>(null),
    dispose: disposeMock,
  }),
}))

vi.mock('@/pages/DashboardEditor/scripts/useEditorDataSources', () => ({
  useEditorDataSources: () => ({
    read: vi.fn(),
    readSeries: vi.fn(),
    readBinding: vi.fn(),
  }),
}))

vi.mock('@/pages/DashboardEditor/scripts/useEditorVisibility', () => ({
  useEditorVisibility: () => ({
    frames: ref([]),
    nodes: ref([]),
    toggle: vi.fn(),
    reload: reloadEditingMock,
  }),
}))

vi.mock('@/pages/DashboardEditor/scripts/useEditorPageOps', () => ({
  createEditorPageOps: () => ({
    save: vi.fn().mockResolvedValue(true),
    reload: vi.fn(),
    confirmReload: confirmReloadMock,
    addModule: vi.fn(),
    removeNode: vi.fn(),
    removeSelected: vi.fn(),
    changeSelectedGeometry: vi.fn(),
    toggleSelectedVisible: vi.fn(),
    openSubEditor: vi.fn(),
    consumePicker: vi.fn(() => false),
    closePicker: vi.fn(),
    pickPoint: vi.fn(),
  }),
}))

const offlineOpen = ref(false)
vi.mock('@/pages/DashboardEditor/scripts/useOfflineBindings', () => ({
  useOfflineBindings: (opts: { onSaved: (count: number) => void }) => {
    capturedOfflineSaved = opts.onSaved
    return {
      open: offlineOpen,
      working: ref<string | null>(null),
      blocked: ref(''),
      error: ref(''),
      review: ref<unknown>(null),
      canApply: ref(false),
      setOpen: (v: boolean) => {
        offlineOpen.value = v
      },
      exportTemplate: vi.fn(),
      preview: vi.fn(),
      apply: vi.fn(),
    }
  },
}))

const helpOpen = ref(false)
const previewOpen = ref(false)
const exportOpen = ref(false)
let capturedOfflineSaved: ((count: number) => void) | null = null
let capturedConsumePicker: (() => boolean) | null = null
let capturedExportFailed: ((msg: string) => void) | null = null

vi.mock('@/pages/DashboardEditor/scripts/useEditorExtras', () => ({
  useEditorExtras: (opts: {
    consumePicker: () => boolean
    onExportFailed: (msg: string) => void
    modalOpen: () => boolean
    stageEl: () => HTMLElement | null
    design: () => unknown
    snap: () => unknown
    grid: () => unknown
    fitScale: () => number
    removeSelected: () => void
    dashboardId: () => string
  }) => {
    capturedConsumePicker = opts.consumePicker
    capturedExportFailed = opts.onExportFailed
    void opts.modalOpen()
    void opts.stageEl()
    void opts.design()
    void opts.snap()
    void opts.grid()
    void opts.fitScale()
    void opts.dashboardId()
    return {
      helpOpen,
      previewOpen,
      exportOpen,
      ai: { isOpen: ref(false) },
      contextMenu: {
        state: ref<unknown>(null),
        open: vi.fn(),
        run: vi.fn(),
        close: vi.fn(),
      },
      exportJson: vi.fn(),
      confirmExport: vi.fn(),
    }
  },
}))

import DashboardEditor from '@/pages/DashboardEditor/index.vue'

/**
 * 创建带指定事件声明的轻量占位组件。
 *
 * @param name 占位组件标识名
 * @param emits 组件允许触发的事件列表
 */
function stub(name: string, emits: string[] = []) {
  return defineComponent({
    emits,
    template: `<div data-s="${name}"><slot /><slot name="actions" /></div>`,
  })
}

const ToolbarStub = stub('toolbar', [
  'undo',
  'redo',
  'reload',
  'save',
  'update:zoom',
  'set-snap',
  'select-canvas',
  'tidy',
  'help',
  'preview',
  'export',
  'offline-bindings',
])
const CanvasStub = stub('canvas', ['update:zoom'])
const RightStub = stub('right', ['pick', 'select'])
const OverlaysStub = stub('overlays', ['update:help-open', 'close-preview'])

beforeEach(() => {
  setActivePinia(createPinia())
  toast.success.mockReset()
  toast.error.mockReset()
  reloadEditingMock.mockClear()
  confirmReloadMock.mockReset()
  disposeMock.mockClear()
  offlineOpen.value = false
  helpOpen.value = false
  previewOpen.value = false
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 大屏编辑器页面装配与事件转发行为。 */
describe('DashboardEditor page wiring', () => {
  /** 验证页面转发工具栏、画布与右栏事件，并处理重载确认与卸载释放。 */
  it('转发工具栏、画布缩放、右栏拾取与浮层开关，并处理工具栏重载确认和卸载释放', async () => {
    const wrapper = mount(DashboardEditor, {
      global: {
        stubs: {
          AppShell: stub('shell'),
          EditorToolbar: ToolbarStub,
          EditorNotices: true,
          LeftRail: true,
          EditorCanvas: CanvasStub,
          RightRail: RightStub,
          PointBindingChoiceDialog: true,
          OfflineBindingDialog: true,
          EditorOverlays: OverlaysStub,
        },
      },
    })

    const toolbar = wrapper.getComponent(ToolbarStub)
    toolbar.vm.$emit('update:zoom', 1.25)
    toolbar.vm.$emit('select-canvas')
    toolbar.vm.$emit('help')
    toolbar.vm.$emit('preview')
    toolbar.vm.$emit('offline-bindings')
    expect(helpOpen.value).toBe(true)
    expect(previewOpen.value).toBe(true)
    expect(offlineOpen.value).toBe(true)

    expect(capturedConsumePicker?.()).toBe(true)
    expect(offlineOpen.value).toBe(false)
    expect(capturedConsumePicker?.()).toBe(false)

    capturedOfflineSaved?.(3)
    expect(toast.success).toHaveBeenCalledWith('已保存 3 条绑定')
    capturedExportFailed?.('导出异常')
    expect(toast.error).toHaveBeenCalledWith('导出异常')

    wrapper.getComponent(CanvasStub).vm.$emit('update:zoom', 0.8)
    wrapper.getComponent(RightStub).vm.$emit('pick', 'value')
    wrapper.getComponent(RightStub).vm.$emit('select', null)
    const overlays = wrapper.getComponent(OverlaysStub)
    overlays.vm.$emit('update:help-open', false)
    overlays.vm.$emit('close-preview')
    expect(helpOpen.value).toBe(false)
    expect(previewOpen.value).toBe(false)

    confirmReloadMock.mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    toolbar.vm.$emit('reload')
    await flushPromises()
    expect(reloadEditingMock).not.toHaveBeenCalled()
    toolbar.vm.$emit('reload')
    await flushPromises()
    expect(reloadEditingMock).toHaveBeenCalledTimes(1)

    wrapper.unmount()
    expect(disposeMock).toHaveBeenCalledTimes(1)
  })
})
