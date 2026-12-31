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
import {
  loadOfflineBindingCatalog,
  loadOfflineDatasetCatalog,
} from '@/pages/DashboardEditor/scripts/offlineBindingCatalog'
import type {
  OfflineBindingAccess,
  OfflineBindingRow,
} from '@/pages/DashboardEditor/scripts/offlineBindingTypes'
import {
  exportOfflineBindingWorkbook,
  readOfflineBindingFile,
} from '@/pages/DashboardEditor/scripts/offlineBindingWorkbook'
import { downloadBytes } from '@/utils/downloadJson'
import { useOfflineBindings } from '@/pages/DashboardEditor/scripts/useOfflineBindings'

vi.mock('@/api/dashboard', () => ({ getDashboard: vi.fn() }))
vi.mock('@/pages/DashboardEditor/scripts/offlineBindingCatalog', () => ({
  loadOfflineBindingCatalog: vi.fn(),
  loadOfflineDatasetCatalog: vi.fn(),
}))
vi.mock('@/pages/DashboardEditor/scripts/offlineBindingWorkbook', () => ({
  readOfflineBindingFile: vi.fn(),
  exportOfflineBindingCsv: vi.fn(),
  exportOfflineBindingWorkbook: vi.fn(),
}))
vi.mock('@/utils/downloadJson', () => ({
  downloadBytes: vi.fn(),
  downloadCsv: vi.fn(),
}))

// 测试用画布节点载荷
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
// 测试用大屏载荷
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
// 测试用模块清单
const MANIFEST: ModuleManifest = {
  type: 'reading-card',
  displayName: '读数卡片',
  category: '测试',
  defaultSize: { width: 100, height: 60 },
  configSchema: [],
  bindings: [
    { key: 'value', label: '实时读数', dataType: 'number' },
    { key: 'calculated', label: '计算读数', dataType: 'number' },
    { key: 'curve', label: '归档读数', dataType: 'number', isTimeSeries: true },
  ],
  component: () => Promise.resolve({ default: {} }),
}
const POINT_KEY = '01a2371a-0000-7000-8000-000000000001:outlet_temp' // 测试点位键
const DATASET_KEY = 'ds:air_energy:efficiency' // 测试台账列键
const CSV = new File([], '点位回填.csv') // 测试用导入文件
// 测试用点位回填行
const POINT_ROW: OfflineBindingRow = {
  dashboardId: 'screen1',
  dashboardVersion: 3,
  nodeId: 'node1',
  fieldKey: 'value',
  entityId: '',
  targetSourceCode: 'opcua-main',
  targetPointCode: 'outlet_temp',
  rowNumber: 2,
}
// 测试用台账列回填行
const DATASET_ROW: OfflineBindingRow = {
  ...POINT_ROW,
  fieldKey: 'calculated',
  targetSourceCode: '',
  targetPointCode: '',
  targetDatasetCode: 'air_energy',
  targetColumnKey: 'efficiency',
  rowNumber: 3,
}

/**
 * 挂载离线绑定组合式函数测试上下文。
 *
 * @param access 当前测试账号的数据访问权限
 */
function setup(
  access: OfflineBindingAccess = { collect: true, dataset: true },
) {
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
      /** 初始化宿主组件并绑定离线绑定特性。 */
      setup() {
        const editor = useDashboardEditor(() => MANIFEST)
        editor.reset(SCREEN.nodes)
        context.editor = editor
        context.feature = useOfflineBindings({
          file,
          editor,
          isMetaDirty: () => false,
          getManifest: () => MANIFEST,
          access: () => access,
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
  vi.mocked(readOfflineBindingFile).mockResolvedValue([POINT_ROW])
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
  vi.mocked(loadOfflineDatasetCatalog).mockResolvedValue([
    {
      tableCode: 'air_energy',
      tableName: '空压台账',
      columnKey: 'efficiency',
      name: '能效',
      unit: null,
      dataType: 'number',
      source: 'formula',
      datasetKey: DATASET_KEY,
    },
  ])
})

/** 离线绑定预览、权限校验与带版本保存行为。 */
describe('离线绑定保存', () => {
  /** 验证预览阶段只读并在确认保存后更新编辑器基线。 */
  it('预览时只读，确认后提交预览版本，并刷新编辑器基线', async () => {
    const { feature, editor, file, onSaved, wrapper } = setup()
    try {
      await feature.preview(CSV)
      expect(file.save).not.toHaveBeenCalled()
      expect(loadOfflineDatasetCatalog).not.toHaveBeenCalled()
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

  /** 验证单份回填表可同时预览并保存实时、归档和台账绑定。 */
  it('同一份回填表预览并保存实时、归档和台账最新值', async () => {
    vi.mocked(readOfflineBindingFile).mockResolvedValue([
      POINT_ROW,
      DATASET_ROW,
      { ...POINT_ROW, fieldKey: 'curve', rowNumber: 4 },
    ])
    const { feature, file, wrapper } = setup()
    try {
      await feature.preview(CSV)
      expect(feature.canApply.value).toBe(true)
      expect(file.save).not.toHaveBeenCalled()
      expect(loadOfflineDatasetCatalog).toHaveBeenCalledWith(
        expect.any(AbortSignal),
        new Set(['air_energy']),
      )
      const prepared = feature.review.value?.plan.nodes
      if (prepared === undefined) throw new Error('未生成预览')
      file.save.mockResolvedValue({ ...SCREEN, rowVersion: 4, nodes: prepared })

      await feature.apply()

      expect(file.save).toHaveBeenCalledOnce()
      const saved = file.save.mock.calls[0]?.[0].nodes[0]?.bindings
      expect(saved).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            source_kind: 'opcua',
            node_key: POINT_KEY,
          }),
          expect.objectContaining({
            source_kind: 'archive',
            detail_json: { node_key: POINT_KEY, range: { last_window: '1h' } },
          }),
          expect.objectContaining({
            source_kind: 'dataset',
            node_key: null,
            detail_json: { dataset_key: DATASET_KEY, range: {} },
          }),
        ]),
      )
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证仅具台账权限账号可导入公式列而不加载采集目录。 */
  it('台账专用账号可导入公式列，无需读取采集目录', async () => {
    vi.mocked(readOfflineBindingFile).mockResolvedValue([DATASET_ROW])
    const { feature, wrapper } = setup({ collect: false, dataset: true })
    try {
      await feature.preview(CSV)
      expect(feature.canApply.value).toBe(true)
      expect(loadOfflineBindingCatalog).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证仅具台账权限账号导出的模板只含台账列目录。 */
  it('台账专用账号的 Excel 模板只添加台账列目录', async () => {
    const workbook = new Blob()
    vi.mocked(exportOfflineBindingWorkbook).mockResolvedValue(workbook)
    const { feature, wrapper } = setup({ collect: false, dataset: true })
    try {
      await feature.exportTemplate('xlsx')
      expect(loadOfflineBindingCatalog).not.toHaveBeenCalled()
      const input = vi.mocked(exportOfflineBindingWorkbook).mock.calls[0]?.[0]
      expect(input?.points).toBeUndefined()
      expect(input?.datasetColumns).toEqual([
        expect.objectContaining({ datasetKey: DATASET_KEY }),
      ])
      expect(downloadBytes).toHaveBeenCalledWith(
        workbook,
        '监测大屏-点位绑定模板.xlsx',
      )
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证无台账权限时拒绝台账列回填且不触发保存。 */
  it('缺少台账查看权限时明确拒绝台账回填', async () => {
    vi.mocked(readOfflineBindingFile).mockResolvedValue([DATASET_ROW])
    const { feature, file, wrapper } = setup({ collect: true, dataset: false })
    try {
      await feature.preview(CSV)
      expect(feature.error.value).toContain('缺少台账查看权限')
      expect(feature.canApply.value).toBe(false)
      expect(loadOfflineDatasetCatalog).not.toHaveBeenCalled()
      expect(file.save).not.toHaveBeenCalled()
    } finally {
      wrapper.unmount()
    }
  })

  /** 验证服务端版本已变更时阻止提交保存。 */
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

  /** 验证存在未保存草稿时阻止回填覆盖当前编辑内容。 */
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
