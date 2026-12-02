/** @fileoverview 离线回填预览与编辑器的带版本保存。 */
import type {
  DashboardNodePayload,
  DashboardPayload,
  ModuleManifest,
} from '@dt/contracts'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, ref, shallowRef } from 'vue'

import { getDashboard } from '@/api/dashboard'
import type { DashboardDoc } from '@/composables/useDashboardDoc'
import { useDashboardEditor } from '@/composables/useDashboardEditor'
import { loadOfflineBindingCatalog } from '@/pages/DashboardEditor/scripts/offlineBindingCatalog'
import { readOfflineBindingFile } from '@/pages/DashboardEditor/scripts/offlineBindingWorkbook'
import { useOfflineBindings } from '@/pages/DashboardEditor/scripts/useOfflineBindings'

vi.mock('@/api/dashboard', () => ({ getDashboard: vi.fn() }))
vi.mock('@/pages/DashboardEditor/scripts/offlineBindingCatalog', () => ({
  loadOfflineBindingCatalog: vi.fn(),
}))
vi.mock('@/pages/DashboardEditor/scripts/offlineBindingWorkbook', () => ({
  readOfflineBindingFile: vi.fn(),
  exportOfflineBindingCsv: vi.fn(),
  exportOfflineBindingWorkbook: vi.fn(),
}))

const NODE: DashboardNodePayload = {
  id: 'node1',
  dashboardId: 'screen1',
  parentId: null,
  clientKey: null,
  moduleType: 'reading-card',
  x: 220,
  y: 50,
  w: 100,
  h: 60,
  zIndex: 0,
  isVisible: true,
  configJson: { title: '出口' },
  bindings: [],
  createdAt: '',
  updatedAt: '',
}
const SCREEN: DashboardPayload = {
  id: 'screen1',
  projectId: 'p1',
  name: '监测大屏',
  description: null,
  designWidth: 1920,
  designHeight: 1080,
  themeJson: {},
  chromeJson: {},
  rowVersion: 3,
  schemaVersion: 1,
  isPublic: false,
  createdAt: '',
  updatedAt: '',
  nodes: [NODE],
}
const MANIFEST: ModuleManifest = {
  type: 'reading-card',
  displayName: '读数卡片',
  category: '测试',
  defaultSize: { width: 100, height: 60 },
  configSchema: [],
  bindings: [{ key: 'value', label: '实时读数', dataType: 'number' }],
  component: () => Promise.resolve({ default: {} }),
}
const POINT_KEY = '01a2371a-0000-7000-8000-000000000001:outlet_temp'
const CSV = new File([], '点位回填.csv')

function setup() {
  const file = {
    resourceVersion: 1,
    dashboard: shallowRef<DashboardPayload | null>(SCREEN),
    loading: ref(false),
    saving: ref(false),
    conflict: ref<string | null>(null),
    error: ref<string | null>(null),
    save: vi.fn<DashboardDoc['save']>(),
    load: vi.fn<DashboardDoc['load']>(),
    saveMeta: vi.fn<DashboardDoc['saveMeta']>(),
    dispose: vi.fn(),
  } satisfies DashboardDoc
  const context: {
    feature?: ReturnType<typeof useOfflineBindings>
    editor?: ReturnType<typeof useDashboardEditor>
  } = {}
  const onSaved = vi.fn()
  const wrapper = mount(
    defineComponent({
      setup() {
        const editor = useDashboardEditor(() => MANIFEST)
        editor.reset(SCREEN.nodes)
        context.editor = editor
        context.feature = useOfflineBindings({
          file,
          editor,
          isMetaDirty: () => false,
          getManifest: () => MANIFEST,
          onSaved,
        })
        return () => null
      },
    }),
  )
  if (context.feature === undefined || context.editor === undefined)
    throw new Error('未挂载编辑器')
  context.feature.setOpen(true)
  return {
    feature: context.feature,
    editor: context.editor,
    wrapper,
    file,
    onSaved,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(getDashboard).mockResolvedValue(SCREEN)
  vi.mocked(readOfflineBindingFile).mockResolvedValue([
    {
      dashboardId: 'screen1',
      dashboardVersion: 3,
      nodeId: 'node1',
      fieldKey: 'value',
      entityId: '',
      targetSourceCode: 'opcua-main',
      targetPointCode: 'outlet_temp',
      rowNumber: 2,
    },
  ])
  vi.mocked(loadOfflineBindingCatalog).mockResolvedValue([
    {
      sourceCode: 'opcua-main',
      sourceName: '现场 OPC UA',
      pointCode: 'outlet_temp',
      name: '出口温度',
      description: null,
      unit: '℃',
      dataType: 'float',
      archiveEnabled: true,
      nodeKey: POINT_KEY,
    },
  ])
})

describe('离线绑定保存', () => {
  it('预览时只读，确认后提交预览版本，并刷新编辑器基线', async () => {
    const { feature, editor, file, onSaved, wrapper } = setup()
    try {
      await feature.preview(CSV)
      expect(file.save).not.toHaveBeenCalled()
      expect(feature.canApply.value).toBe(true)
      const prepared = feature.review.value?.plan.nodes
      if (prepared === undefined) throw new Error('未生成预览')
      file.save.mockResolvedValue({ ...SCREEN, rowVersion: 4, nodes: prepared })

      await feature.apply()

      expect(file.save).toHaveBeenCalledWith({
        expectedVersion: 3,
        nodes: [
          expect.objectContaining({
            x: NODE.x,
            config_json: NODE.configJson,
            bindings: [expect.objectContaining({ node_key: POINT_KEY })],
          }),
        ],
      })
      expect(editor.nodes.value[0]?.bindings[0]?.nodeKey).toBe(POINT_KEY)
      expect(editor.isDirty.value).toBe(false)
      expect(feature.open.value).toBe(false)
      expect(onSaved).toHaveBeenCalledWith(1)
    } finally {
      wrapper.unmount()
    }
  })

  it('服务器大屏版本变化时不提供提交', async () => {
    vi.mocked(getDashboard).mockResolvedValue({ ...SCREEN, rowVersion: 4 })
    const { feature, file, wrapper } = setup()
    try {
      await feature.preview(CSV)
      await feature.apply()
      expect(feature.error.value).toContain('重新加载')
      expect(file.save).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  it('已有草稿或预览期间新增的草稿均不能被回填覆盖', async () => {
    const { feature, editor, file, wrapper } = setup()
    try {
      await feature.preview(CSV)
      editor.apply(() => [{ ...NODE, x: 350 }])
      await feature.apply()
      expect(feature.blocked.value).toBe('请先保存大屏草稿')
      expect(file.save).not.toHaveBeenCalled()
      expect(editor.nodes.value[0]?.x).toBe(350)
    } finally {
      wrapper.unmount()
    }
  })
})
