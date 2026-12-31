/**
 * @fileoverview 采集点位表集成接线：表格/卡片双视图、批量操作条、写值/设置/删除与 HTTP 映射入口。
 */
import { createPinia, setActivePinia } from 'pinia'
import { computed, defineComponent, ref } from 'vue'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  PERMISSION_CODES,
  type AuthUser,
  type CollectPoint,
  type CollectSource,
} from '@dt/contracts'
import { DtCheckbox, DtSwitch } from '@dt/ui'

import * as collect from '@/api/collect'
import { useAuthStore } from '@/stores/auth'

// 测试用采集点位夹具
const POINT: CollectPoint = {
  id: 'pt-1',
  source_id: 'src-1',
  code: 'T01',
  name: '供水温度',
  address: 'ns=2;s=T01',
  node_key: 'opcua:src-1:T01',
  data_type: 'float',
  unit: '℃',
  sampling_interval_ms: 1000,
  deadband: 0,
  archive_enabled: true,
  archive_max_interval_ms: 60000,
  archive_retention_days: null,
  description: null,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 测试用 OPC UA 数据源夹具
const SOURCE: CollectSource = {
  id: 'src-1',
  code: 'OPC01',
  name: '一号 OPC',
  description: null,
  protocol: 'opcua',
  endpoint: 'opc.tcp://127.0.0.1:4840',
  username: null,
  has_credential: false,
  options_json: {},
  read_mode: 'subscribe',
  poll_interval_ms: 1000,
  is_enabled: true,
  point_count: 1,
  live_point_limit: 1,
  runtime: {
    state: 'online',
    point_count: 1,
    error_category: null,
    error_detail: null,
    leader_instance: null,
    updated_at: null,
  },
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

const reloadMock = vi.fn().mockResolvedValue(undefined)
const editingStub = {
  formOpen: ref(false),
  editing: ref<CollectPoint | null>(null),
  formBusy: ref(false),
  writeOpen: ref(false),
  writing: ref<CollectPoint | null>(null),
  writeBusy: ref(false),
  importOpen: ref(false),
  exporting: ref(false),
  openCreate: vi.fn(),
  openEdit: vi.fn(),
  openWrite: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  write: vi.fn(),
  exportCsv: vi.fn(),
}
const selectedIds = ref<Set<string>>(new Set(['pt-1']))
const archiveStub = {
  selected: selectedIds,
  selectedCount: computed(() => selectedIds.value.size),
  rowBusy: ref<Set<string>>(new Set()),
  batchBusy: ref(false),
  failures: ref<Map<string, string>>(new Map([['pt-1', '归档异常']])),
  toggleSelect: vi.fn(),
  toggleArchive: vi.fn(),
  selectAll: vi.fn(),
  clearSelection: vi.fn(),
  batchArchive: vi.fn(),
}

vi.mock('@/pages/Collect/scripts/usePointList', () => ({
  usePointList: () => ({
    keyword: ref(''),
    status: ref('all'),
    setStatus: vi.fn(),
    emptyState: computed(() => ({ title: '空' })),
    list: {
      items: ref([POINT]),
      total: ref(1),
      loading: ref(false),
      error: ref(''),
      pager: ref({ page: 1, size: 20, total: 1 }),
      goToPage: vi.fn(),
      setSize: vi.fn(),
      reload: reloadMock,
      reloadFromFirstPage: vi.fn(),
    },
  }),
}))

vi.mock('@/pages/Collect/scripts/useLiveValues', () => ({
  useLiveValues: () => ({
    isConnected: ref(true),
    samples: ref(
      new Map([[POINT.node_key, { value: 22.5, ts_ms: 1, quality: 'good' }]]),
    ),
    staleKeys: ref(new Set<string>()),
    lastGood: new Map(),
  }),
}))

vi.mock('@/pages/Collect/scripts/usePointOps', () => ({
  usePointOps: () => ({}),
}))

vi.mock('@/pages/Collect/scripts/usePointEditing', () => ({
  usePointEditing: () => editingStub,
}))

vi.mock('@/pages/Collect/scripts/useArchiveOps', () => ({
  useArchiveOps: () => archiveStub,
}))

import NodeTable from '@/pages/Collect/components/NodeTable.vue'

// 测试用具备管理与操作权限的用户夹具
const USER: AuthUser = {
  id: 'u-1',
  username: 'admin',
  email: 'a@b.c',
  full_name: 'Admin',
  avatar_url: null,
  phone: null,
  is_active: true,
  last_login_at: null,
  role: { id: 'r-1', name: 'admin', description: null, is_builtin: true },
  role_permissions: [],
  direct_permissions: [],
  permissions: [
    PERMISSION_CODES.collectManage,
    PERMISSION_CODES.collectOperate,
  ],
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

/**
 * 生成供集成测试使用的子组件桩。
 * @param name 桩标识名
 * @param emits 需要声明的事件名称列表
 */
function makeStub(name: string, emits: string[] = []) {
  return defineComponent({ emits, template: `<div data-s="${name}" />` })
}

const ToolbarStub = makeStub('toolbar', [
  'search',
  'select-page',
  'create',
  'import-csv',
  'export-csv',
])
const BatchBarStub = makeStub('batch', ['edit', 'batch', 'remove', 'clear'])
const BatchEditStub = makeStub('batch-edit', ['close', 'saved'])
const DetailStub = makeStub('detail', ['close'])
const ImportStub = makeStub('import', ['imported'])
const HttpMapBtnStub = makeStub('http-btn', ['open'])
const HttpMapDlgStub = makeStub('http-dlg', ['imported'])

beforeEach(() => {
  setActivePinia(createPinia())
  useAuthStore().user = USER
  archiveStub.selected.value = new Set(['pt-1'])
  reloadMock.mockClear()
  editingStub.openEdit.mockClear()
  editingStub.openWrite.mockClear()
  editingStub.exportCsv.mockClear()
  archiveStub.selectAll.mockClear()
  archiveStub.toggleSelect.mockClear()
  archiveStub.toggleArchive.mockClear()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** NodeTable 表格交互与外部接线测试。 */
describe('NodeTable', () => {
  /** 验证行操作、批量操作、工具栏回调、详情弹窗及 HTTP 映射入口。 */
  it('覆盖表格行动作、批量条、工具栏回调、详情弹窗、HTTP 映射与 reload 暴露', async () => {
    vi.spyOn(collect, 'deletePoint').mockResolvedValue(undefined)
    vi.spyOn(collect, 'deletePoints').mockResolvedValue(undefined)
    const wrapper = mount(NodeTable, {
      props: { source: SOURCE },
      global: {
        stubs: {
          Teleport: true,
          NodeTableToolbar: ToolbarStub,
          BatchActionBar: BatchBarStub,
          BatchEditDialog: BatchEditStub,
          PointDetailDialog: DetailStub,
          PointFormDialog: true,
          WriteValueDialog: true,
          ImportPointsDialog: ImportStub,
          HttpPointMappingButton: HttpMapBtnStub,
          HttpPointMappingDialog: HttpMapDlgStub,
          ForceDeleteDialog: true,
        },
      },
    })
    await flushPromises()

    wrapper.getComponent(DtCheckbox).vm.$emit('update:modelValue', false)
    expect(archiveStub.toggleSelect).toHaveBeenCalledWith('pt-1', false)
    wrapper.getComponent(DtSwitch).vm.$emit('update:modelValue', false)
    expect(archiveStub.toggleArchive).toHaveBeenCalledWith(POINT, false)

    const nameBtn = wrapper
      .findAll('button')
      .find((b) => b.text().includes('供水温度'))
    await nameBtn?.trigger('click')
    wrapper.getComponent(DetailStub).vm.$emit('close')

    await wrapper.find('button[aria-label="写值"]').trigger('click')
    await wrapper
      .find(
        'button[aria-label="点位设置（记录历史 / 归档死区 / 心跳 / 保留期）"]',
      )
      .trigger('click')
    await wrapper.find('button[aria-label="删除点位"]').trigger('click')
    expect(editingStub.openWrite).toHaveBeenCalledWith(POINT)
    expect(editingStub.openEdit).toHaveBeenCalledWith(POINT)

    const batch = wrapper.getComponent(BatchBarStub)
    batch.vm.$emit('edit')
    await flushPromises()
    const batchDlg = wrapper.getComponent(BatchEditStub)
    batchDlg.vm.$emit('saved')
    batchDlg.vm.$emit('close')
    batch.vm.$emit('remove')

    const toolbar = wrapper.getComponent(ToolbarStub)
    toolbar.vm.$emit('search')
    toolbar.vm.$emit('select-page')
    toolbar.vm.$emit('import-csv')
    toolbar.vm.$emit('export-csv')
    expect(archiveStub.selectAll).toHaveBeenCalledWith(['pt-1'])
    expect(editingStub.exportCsv).toHaveBeenCalledWith('OPC01')

    wrapper.getComponent(ImportStub).vm.$emit('imported')
    await (wrapper.vm as unknown as { reload: () => Promise<void> }).reload()

    await wrapper.setProps({
      source: { ...SOURCE, id: 'src-2', protocol: 'http' },
    })
    await flushPromises()
    wrapper.getComponent(HttpMapBtnStub).vm.$emit('open')
    wrapper.getComponent(HttpMapDlgStub).vm.$emit('imported')
    expect(reloadMock).toHaveBeenCalled()
    wrapper.unmount()
  })
})
