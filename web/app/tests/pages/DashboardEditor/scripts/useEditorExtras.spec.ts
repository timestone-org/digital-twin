/**
 * @fileoverview 验证编辑器辅助功能的 Escape 优先级、浮层打开时快捷键挂起、导出 JSON 格式与助手保存工具衔接。
 */
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, shallowRef } from 'vue'
import type {
  DashboardExportPayload,
  DashboardNodePayload,
  DashboardPayload,
  ModuleManifest,
} from '@dt/contracts'

import { exportDashboard } from '@/api/dashboardTransfer'
import { parseExportPackage } from '@/api/dashboardTransferWire'
import { downloadJson } from '@/utils/downloadJson'
import {
  useDashboardEditor,
  type DashboardEditor,
} from '@/composables/useDashboardEditor'
import {
  normalizeEditorGrid,
  normalizeSnapConfig,
} from '@/features/dashboard/canvasSnap'
import type { CanvasZoom } from '@/features/dashboard/canvasZoom'
import { createEditorActions } from '@/pages/DashboardEditor/scripts/editorActions'
import { createArrangeActions } from '@/pages/DashboardEditor/scripts/editorArrange'
import { activeSurface } from '@/features/ai/surfaces'
import {
  useEditorExtras,
  type EditorExtras,
} from '@/pages/DashboardEditor/scripts/useEditorExtras'

vi.mock('@/api/dashboardTransfer', () => ({ exportDashboard: vi.fn() }))
vi.mock('@/utils/downloadJson', () => ({ downloadJson: vi.fn() }))
// 演示模块清单样例
const MANIFEST: ModuleManifest = {
  type: 'demo',
  displayName: '演示',
  category: '演示',
  defaultSize: { width: 100, height: 50 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

/**
 * 构造测试用大屏节点数据。
 * @param id 节点标识
 */
function node(id: string): DashboardNodePayload {
  return {
    id,
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'demo',
    x: 0,
    y: 0,
    w: 100,
    h: 50,
    zIndex: 0,
    isVisible: true,
    configJson: {},
    createdAt: '',
    updatedAt: '',
    bindings: [],
  }
}

/** 编辑器辅助功能测试环境聚合对象。 */
interface Harness {
  editor: DashboardEditor
  extras: EditorExtras
  consumePicker: ReturnType<typeof vi.fn>
  removeSelected: ReturnType<typeof vi.fn>
  save: ReturnType<typeof vi.fn>
  wrapper: ReturnType<typeof mount>
}

/**
 * 挂载宿主组件并初始化编辑器辅助功能测试环境。
 * @param pickerConsumes 挑点面板消费 Escape 按键的回调
 * @param dashboard 可选的大屏初始数据
 */
function setup(
  pickerConsumes: () => boolean,
  dashboard: DashboardPayload | null = null,
): Harness {
  let editor!: DashboardEditor
  let extras!: EditorExtras
  const consumePicker = vi.fn(pickerConsumes)
  const removeSelected = vi.fn()
  const save = vi.fn(() => Promise.resolve({ isSaved: true, message: null }))
  const host = defineComponent({
    /** 初始化宿主组件并装配编辑器辅助功能。 */
    setup() {
      editor = useDashboardEditor(() => MANIFEST)
      editor.reset([node('a')])
      const arrange = createArrangeActions({
        editor,
        getManifest: () => MANIFEST,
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
      })
      extras = useEditorExtras({
        editor,
        actions: createEditorActions({
          editor,
          dashboardId: () => 'd1',
          getManifest: () => MANIFEST,
          design: () => ({ width: 1920, height: 1080 }),
        }),
        arrange,
        dashboard: shallowRef<DashboardPayload | null>(dashboard),
        design: () => ({ width: 1920, height: 1080 }),
        snap: () => normalizeSnapConfig(),
        grid: () => normalizeEditorGrid(),
        zoom: ref<CanvasZoom>(1),
        fitScale: () => 1,
        openSubEditor: vi.fn(),
        removeSelected,
        consumePicker,
        save,
        confirm: { ask: vi.fn(() => Promise.resolve(false)) },
        chrome: {
          card: computed(() => ({})),
          rules: computed(() => []),
          setCard: vi.fn(),
          setInteractions: vi.fn(),
        },
        stageEl: () => null,
        centerOn: vi.fn(),
        onExportFailed: vi.fn(),
        getManifest: () => MANIFEST,
        dashboardId: () => 'd1',
        readSample: () => undefined,
      })
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { editor, extras, consumePicker, removeSelected, save, wrapper }
}

/** 派发窗口 Escape 键盘事件。 */
function pressEscape(): void {
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
}

afterEach(() => {
  localStorage.clear()
  vi.restoreAllMocks()
})

/** 验证 Escape 键在浮层、挑点与选中清理间的消费顺序。 */
describe('Esc 优先链的页面段', () => {
  /** 验证预览打开时 Escape 优先关闭预览。 */
  it('预览开着先关预览：挑点与选中都不动', () => {
    const ctx = setup(() => true)
    ctx.editor.select('a')
    ctx.extras.previewOpen.value = true

    pressEscape()

    expect(ctx.extras.previewOpen.value).toBe(false)
    expect(ctx.consumePicker).not.toHaveBeenCalled()
    expect(ctx.editor.selectedId.value).toBe('a')
    ctx.wrapper.unmount()
  })

  /** 验证预览关闭后挑点消费 Escape 且不清除选中。 */
  it('预览关了才轮到挑点面板，被消费掉就不清选中', () => {
    const ctx = setup(() => true)
    ctx.editor.select('a')

    pressEscape()

    expect(ctx.consumePicker).toHaveBeenCalledTimes(1)
    expect(ctx.editor.selectedId.value).toBe('a')
    ctx.wrapper.unmount()
  })

  /** 验证无人消费 Escape 时清除当前选中。 */
  it('链上没人消费时才清选中', () => {
    const ctx = setup(() => false)
    ctx.editor.select('a')

    pressEscape()

    expect(ctx.editor.selectedId.value).toBeNull()
    ctx.wrapper.unmount()
  })

  /** 验证帮助弹窗优先于预览消费 Escape。 */
  it('帮助弹窗压过预览：帮助开着那一下只关帮助', () => {
    const ctx = setup(() => true)
    ctx.extras.helpOpen.value = true
    ctx.extras.previewOpen.value = true

    pressEscape()

    expect(ctx.extras.helpOpen.value).toBe(false)
    expect(ctx.extras.previewOpen.value).toBe(true)
    ctx.wrapper.unmount()
  })

  /** 验证预览与导出浮层激活期间暂停画布快捷键。 */
  it('预览与导出浮层打开时挂起画布快捷键，不误删不挪动也不触发保存', () => {
    const ctx = setup(() => false)
    ctx.editor.select('a')
    ctx.extras.previewOpen.value = true

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }))
    window.dispatchEvent(
      new KeyboardEvent('keydown', { key: 's', ctrlKey: true }),
    )

    expect(ctx.removeSelected).not.toHaveBeenCalled()
    expect(ctx.save).not.toHaveBeenCalled()
    expect(ctx.editor.nodes.value[0]?.x).toBe(0)

    pressEscape()
    expect(ctx.extras.previewOpen.value).toBe(false)

    ctx.extras.exportOpen.value = true
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete' }))
    expect(ctx.removeSelected).not.toHaveBeenCalled()
    pressEscape()
    expect(ctx.extras.exportOpen.value).toBe(false)
    ctx.wrapper.unmount()
  })
})

// 导出测试用大屏元数据
const DASHBOARD: DashboardPayload = {
  id: 'd1',
  projectId: 'p1',
  name: '演示屏',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  themeJson: {},
  chromeJson: {},
  rowVersion: 1,
  schemaVersion: 2,
  isPublic: false,
  createdAt: '',
  updatedAt: '',
  nodes: [],
}

// 导出接口返回的线形整包样例
const EXPORT_PAYLOAD: DashboardExportPayload = {
  schemaVersion: 2,
  name: '演示屏',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  themeJson: {},
  chromeJson: {},
  nodes: [
    {
      clientKey: 'k1',
      parentClientKey: null,
      moduleType: 'demo',
      x: 0,
      y: 0,
      w: 100,
      h: 50,
      zIndex: 0,
      isVisible: true,
      configJson: {},
      bindings: [],
    },
  ],
}

/** 验证导出 JSON 生成可被导入解析器还原的数据包。 */
describe('导出 JSON', () => {
  /** 验证导出流程输出符合导入契约的线形数据包。 */
  it('落盘的是线形整包：导入端的 parseExportPackage 能原样读回', async () => {
    const ctx = setup(() => true, DASHBOARD)
    vi.mocked(exportDashboard).mockResolvedValue(EXPORT_PAYLOAD)

    ctx.extras.exportJson()
    expect(ctx.extras.exportOpen.value).toBe(true)
    expect(exportDashboard).not.toHaveBeenCalled()
    await ctx.extras.confirmExport(false)
    await ctx.extras.confirmExport(true)
    expect(ctx.extras.exportOpen.value).toBe(false)
    expect(exportDashboard).toHaveBeenCalledWith(DASHBOARD.id, {
      includePointBindings: false,
    })

    expect(downloadJson).toHaveBeenCalledTimes(1)
    expect(vi.mocked(downloadJson).mock.calls[0]?.[1]).toBe('演示屏')
    const saved = vi.mocked(downloadJson).mock.calls[0]?.[0]
    expect(parseExportPackage(saved)).toEqual(EXPORT_PAYLOAD)
    ctx.wrapper.unmount()
  })
})

/** 验证助手保存工具复用页面保存入口。 */
describe('助手的保存工具', () => {
  /** 验证触发助手保存工具调用页面保存回调。 */
  it('接的是页面那条保存路径，不是另写的一套', async () => {
    const ctx = setup(() => true, DASHBOARD)

    await activeSurface()?.run({
      call_id: 'c1',
      name: 'dashboard.save',
      arguments: {},
    })

    expect(ctx.save).toHaveBeenCalledTimes(1)
    ctx.wrapper.unmount()
  })

  /** 验证当前页面暴露保存工具声明。 */
  it('这一页确实把保存工具亮出来了——没亮的话模型压根不会去存', () => {
    const ctx = setup(() => true, DASHBOARD)
    expect(activeSurface()?.tools).toContain('dashboard.save')
    ctx.wrapper.unmount()
  })
})
