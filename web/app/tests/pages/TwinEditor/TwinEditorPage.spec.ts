/**
 * @fileoverview 孪生编辑器页面装配测试：验证工具栏、大纲、视口、检查器、批量配置与保存冲突接线。
 */
import { computed, defineComponent, ref, shallowRef } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { normalizeTwinConfig } from '@dt/twin-config'
import type { TwinConfig } from '@dt/twin-config'
import type { DashboardNodePayload, DashboardPayload } from '@dt/contracts'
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
  useRoute: () => ({ params: { dashboardId: 'dash-1', nodeId: 'node-1' } }),
}))

vi.mock('@/bootstrap/dashboard', () => ({
  installDashboardModules: vi.fn(),
}))

vi.mock('@/features/workspace/useWorkspaceGuard', () => ({
  useWorkspaceGuard: (guard: () => Promise<boolean>) => {
    capturedGuard = guard
  },
}))

vi.mock('@/composables/useUnsavedGuard', () => ({
  useUnsavedGuard: (fn: () => boolean) => {
    capturedUnsaved = fn
  },
}))

const configRef = ref<TwinConfig>(
  normalizeTwinConfig({
    parts: [{ id: 'p1', name: '水泵', meshName: 'pump_mesh' }],
  }),
)
const docIsDirty = ref(true)
const undoMock = vi.fn()
const redoMock = vi.fn()
const commitMock = vi.fn((next: TwinConfig) => {
  configRef.value = next
})
const endMergeMock = vi.fn()
const docRef = shallowRef<{
  config: typeof configRef
  isDirty: typeof docIsDirty
  canUndo: ReturnType<typeof ref<boolean>>
  canRedo: ReturnType<typeof ref<boolean>>
  undo: typeof undoMock
  redo: typeof redoMock
  commit: typeof commitMock
  commitMerged: typeof commitMock
  endMerge: typeof endMergeMock
  bindings: ReturnType<typeof ref<readonly never[]>>
  replaceBindings: ReturnType<typeof vi.fn>
} | null>({
  config: configRef,
  isDirty: docIsDirty,
  canUndo: ref(true),
  canRedo: ref(true),
  undo: undoMock,
  redo: redoMock,
  commit: commitMock,
  commitMerged: commitMock,
  endMerge: endMergeMock,
  bindings: ref([]),
  replaceBindings: vi.fn(),
})

const saveMock = vi.fn<() => Promise<boolean>>()
const reloadMock = vi.fn<() => Promise<void>>().mockResolvedValue(undefined)
const conflictRef = ref<string | null>(null)
const saveErrorRef = ref<string | null>(null)
const savingRef = ref(false)
const loadingRef = ref(false)
const errorRef = ref<string | null>(null)

const dashboardRef = ref<DashboardPayload | null>({
  id: 'dash-1',
  projectId: 'proj-1',
  name: '冷站大屏',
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
})
const nodeRef = ref<DashboardNodePayload | null>({
  id: 'node-1',
  dashboardId: 'dash-1',
  parentId: null,
  clientKey: null,
  moduleType: 'twin-3d',
  x: 0,
  y: 0,
  w: 800,
  h: 600,
  zIndex: 1,
  isVisible: true,
  configJson: {},
  bindings: [],
  createdAt: '',
  updatedAt: '',
})

vi.mock('@/pages/TwinEditor/scripts/useTwinEditorPage', () => ({
  useTwinEditorPage: () => ({
    doc: docRef,
    dashboard: dashboardRef,
    node: nodeRef,
    loading: loadingRef,
    error: errorRef,
    saving: savingRef,
    conflict: conflictRef,
    saveError: saveErrorRef,
    targetSize: ref({ width: 800, height: 600 }),
    save: saveMock,
    reload: reloadMock,
  }),
}))

vi.mock('@/pages/TwinEditor/scripts/useTwinBindings', () => ({
  useTwinBindings: () => ({
    bindings: computed(() => []),
    liveValues: computed(() => ({ animations: {} })),
    datasetWarning: ref<string | null>(null),
    pickingFieldKey: ref<string | null>(null),
    readBinding: vi.fn(),
    write: vi.fn(),
    drop: vi.fn(),
    bind: vi.fn(),
    removeRow: vi.fn(),
  }),
}))

vi.mock('@/pages/TwinEditor/scripts/useTwinAi', () => ({
  useTwinAi: () => ({ isOpen: ref(false) }),
}))

let capturedShortcuts: {
  save: () => void
  undo: () => void
  redo: () => void
  remove: () => void
} | null = null
let capturedGuard: (() => Promise<boolean>) | null = null
let capturedUnsaved: (() => boolean) | null = null

vi.mock('@/pages/TwinEditor/scripts/useTwinShortcuts', () => ({
  useTwinShortcuts: (opts: {
    handlers: NonNullable<typeof capturedShortcuts>
    suspended: () => boolean
  }) => {
    capturedShortcuts = opts.handlers
    void opts.suspended()
  },
}))

import TwinEditor from '@/pages/TwinEditor/index.vue'

/**
 * 构造用于页面装配测试的轻量桩组件。
 * @param name 桩组件标识名
 * @param emits 声明的事件名列表
 * @param exposed 对外暴露的方法与属性
 */
function stub(
  name: string,
  emits: string[] = [],
  exposed: Record<string, unknown> = {},
) {
  return defineComponent({
    emits,
    /**
     * 暴露桩组件对外接口。
     * @param _props 组件属性
     * @param ctx 组件上下文
     */
    setup(_props, { expose }) {
      expose(exposed)
      return {}
    },
    template: `<div data-s="${name}"><slot /><slot name="actions" /></div>`,
  })
}

const ToolbarStub = stub('toolbar', [
  'toggle-focus',
  'batch',
  'save',
  'undo',
  'redo',
  'toggle-issues',
  'update:navigation-mode',
])
const LeftStub = stub('left', [
  'focus',
  'select-animation',
  'select',
  'add',
  'add-in-folder',
  'place',
  'bulk-add',
  'remove',
  'duplicate',
  'move',
  'toggle-editor-visible',
  'add-folder',
  'rename-folder',
  'remove-folder',
  'move-into-folder',
  'remove-from-folder',
  'create-folder-with-item',
])
const ToolsStub = stub('tools', [
  'focus',
  'overview',
  'isolate',
  'reset',
  'back',
])
const ViewportStub = stub(
  'viewport',
  [
    'select',
    'pick-node',
    'pick-position',
    'cancel-pick',
    'model-nodes',
    'model-animations',
    'status',
    'frame-origin',
    'roam-preview',
    'entity-transform',
    'entity-transform-end',
    'marquee-nodes',
  ],
  {
    snapshot: vi.fn(() => ({ position: [0, 0, 5], target: [0, 0, 0] })),
    focus: vi.fn(),
    isolate: vi.fn(),
    restore: vi.fn(),
    resetView: vi.fn(),
    stageEl: vi.fn(() => null),
  },
)
const PreviewStub = stub('preview', ['roam-playing', 'part-detail-view'], {
  showPartMode: vi.fn(),
  showConfiguration: vi.fn(),
  editPartDetailView: vi.fn(),
  playRoam: vi.fn(),
  stopRoam: vi.fn(),
})
const DiagStub = stub('diag', ['focus'])
const SelCtxStub = stub('sel-ctx', ['select', 'focus', 'select-animation'])
const AnimStub = stub('anim', ['patch', 'pick', 'drop', 'test'])
const RightStub = stub('right', [
  'patch',
  'request-pick',
  'cancel-pick',
  'capture-camera',
  'capture-part-view',
  'edit-part-detail-view',
  'select-part',
  'preview-roam',
  'stop-roam-preview',
  'write-binding',
  'drop-binding',
  'add-binding',
  'pick-point',
  'remove-binding-row',
])
const BatchStub = stub('batch', ['update:open', 'copy', 'replace'])
const OverlaysStub = stub('overlays', ['add-parts', 'update:bulk-open'])

// 页面子组件桩映射表
const STUBS = {
  AppShell: stub('shell'),
  TwinEditorToolbar: ToolbarStub,
  TwinLeftPane: LeftStub,
  TwinViewportTools: ToolsStub,
  TwinViewport: ViewportStub,
  TwinConfigPreview: PreviewStub,
  TwinDiagnosticsPanel: DiagStub,
  TwinSelectionContext: SelCtxStub,
  TwinAnimationInspector: AnimStub,
  TwinRightPane: RightStub,
  TwinBatchConfig: BatchStub,
  TwinOverlays: OverlaysStub,
}

beforeEach(() => {
  toast.success.mockReset()
  toast.error.mockReset()
  confirm.ask.mockReset()
  saveMock.mockReset()
  reloadMock.mockClear()
  undoMock.mockClear()
  redoMock.mockClear()
  commitMock.mockClear()
  conflictRef.value = null
  saveErrorRef.value = null
  docIsDirty.value = true
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** TwinEditor 页面事件接线与保存流程测试。 */
describe('TwinEditor page wiring', () => {
  /** 验证页面正确转发各子区域事件。 */
  it('转发工具栏、大纲、视口、检查器、动画与批量配置事件', async () => {
    const wrapper = mount(TwinEditor, { global: { stubs: STUBS } })

    const toolbar = wrapper.getComponent(ToolbarStub)
    toolbar.vm.$emit('toggle-focus')
    toolbar.vm.$emit('batch')
    toolbar.vm.$emit('undo')
    toolbar.vm.$emit('redo')
    toolbar.vm.$emit('toggle-issues')
    toolbar.vm.$emit('update:navigation-mode', 'fly')
    await flushPromises()

    const left = wrapper.getComponent(LeftStub)
    left.vm.$emit('focus', { kind: 'model' })
    left.vm.$emit('select', { kind: 'parts', id: 'p1' })
    left.vm.$emit('add', 'anchors')
    left.vm.$emit('add', 'parts')
    left.vm.$emit('add-in-folder', { kind: 'panels', folderId: 'f1' })
    left.vm.$emit('place', { kind: 'anchors', position: [0, 0, 0] })
    left.vm.$emit('bulk-add')
    left.vm.$emit('add-folder', 'parts')
    left.vm.$emit('create-folder-with-item', { kind: 'parts', id: 'p1' })
    left.vm.$emit('duplicate', { kind: 'parts', id: 'p1' })
    left.vm.$emit('move', { kind: 'parts', id: 'p1', delta: 1 })
    left.vm.$emit('rename-folder', { id: 'f1', name: '新夹' })
    left.vm.$emit('move-into-folder', { folderId: 'f1', id: 'p1' })
    left.vm.$emit('remove-from-folder', 'p1')
    left.vm.$emit('remove-folder', 'f1')
    left.vm.$emit('remove', { kind: 'parts', id: 'p1' })

    const tools = wrapper.getComponent(ToolsStub)
    tools.vm.$emit('focus')
    tools.vm.$emit('overview')
    tools.vm.$emit('isolate')
    tools.vm.$emit('reset')
    tools.vm.$emit('back')

    const vp = wrapper.getComponent(ViewportStub)
    vp.vm.$emit('select', null)
    vp.vm.$emit('model-nodes', ['pump_mesh'])
    vp.vm.$emit('model-animations', [{ name: 'spin', duration: 1 }])
    vp.vm.$emit('status', 'ready')
    vp.vm.$emit('frame-origin', [1, 2, 3])
    vp.vm.$emit('roam-preview', true)
    vp.vm.$emit('entity-transform', {
      kind: 'anchors',
      id: 'a1',
      position: [0, 1, 0],
    })
    vp.vm.$emit('entity-transform-end')

    wrapper.getComponent(PreviewStub).vm.$emit('roam-playing', false)
    wrapper.getComponent(DiagStub).vm.$emit('focus', { kind: 'model' })

    const right = wrapper.getComponent(RightStub)
    right.vm.$emit('patch', {})
    right.vm.$emit('edit-part-detail-view', 'p1')
    right.vm.$emit('select-part', 'p1')
    right.vm.$emit('preview-roam')
    right.vm.$emit('stop-roam-preview')
    right.vm.$emit('pick-point', 'f1')
    await flushPromises()

    wrapper.getComponent(SelCtxStub).vm.$emit('select-animation', 'spin')
    await flushPromises()
    const anim = wrapper.getComponent(AnimStub)
    anim.vm.$emit('patch', {})
    anim.vm.$emit('pick', 'anim[0].value')
    anim.vm.$emit('test', 'play')

    const batch = wrapper.getComponent(BatchStub)
    batch.vm.$emit('update:open', false)
    batch.vm.$emit('copy', configRef.value)
    batch.vm.$emit('replace', [])

    const overlays = wrapper.getComponent(OverlaysStub)
    overlays.vm.$emit('add-parts', [])
    overlays.vm.$emit('update:bulk-open', false)

    expect(undoMock).toHaveBeenCalledTimes(1)
    expect(redoMock).toHaveBeenCalledTimes(1)
    wrapper.unmount()
  })

  /** 验证保存结果反馈、冲突重载、快捷键与未保存离开守卫。 */
  it('处理保存成功、冲突确认重载、保存失败、快捷键与未保存守卫', async () => {
    const wrapper = mount(TwinEditor, { global: { stubs: STUBS } })
    const toolbar = wrapper.getComponent(ToolbarStub)

    saveMock.mockResolvedValueOnce(true)
    toolbar.vm.$emit('save')
    await flushPromises()
    expect(toast.success).toHaveBeenCalledWith('孪生场景已保存')

    saveMock.mockResolvedValueOnce(false)
    conflictRef.value = '他人已更新。'
    confirm.ask.mockResolvedValueOnce(true)
    toolbar.vm.$emit('save')
    await flushPromises()
    expect(reloadMock).toHaveBeenCalledTimes(1)

    saveMock.mockResolvedValueOnce(false)
    conflictRef.value = null
    saveErrorRef.value = '网络异常'
    toolbar.vm.$emit('save')
    await flushPromises()
    expect(toast.error).toHaveBeenCalledWith('网络异常')

    saveMock.mockResolvedValueOnce(true)
    capturedShortcuts?.save()
    capturedShortcuts?.undo()
    capturedShortcuts?.redo()
    capturedShortcuts?.remove()
    await flushPromises()

    expect(capturedUnsaved?.()).toBe(true)
    confirm.ask.mockResolvedValueOnce(false)
    expect(await capturedGuard?.()).toBe(false)
    docIsDirty.value = false
    expect(await capturedGuard?.()).toBe(true)
    wrapper.unmount()
  })
})
