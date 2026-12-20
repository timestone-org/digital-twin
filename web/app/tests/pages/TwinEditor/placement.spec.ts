/** @fileoverview 验证新建锚点与信息牌的拾取放置、取消无草稿、整笔撤销及台账过期提示契约。 */
import type { BindingPayload, DashboardPayload } from '@dt/contracts'
import type * as ThreeCore from '@dt/three-core'
import type { EditorSceneOptions } from '@dt/three-core'
import {
  TWIN_CONFIG_KEY,
  normalizeTwinConfig,
  type TwinConfig,
} from '@dt/twin-config'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as dashboardApi from '@/api/dashboard'
import * as apiClient from '@/api/client'
import type * as RealtimeChannel from '@/composables/useRealtimeChannel'
import TwinEditor from '@/pages/TwinEditor/index.vue'
import TwinLeftPane from '@/pages/TwinEditor/components/TwinLeftPane.vue'
import TwinViewport from '@/pages/TwinEditor/components/TwinViewport.vue'

const seam = vi.hoisted<{ scene: EditorSceneOptions | null }>(() => ({
  scene: null,
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({ params: { dashboardId: 'd1', nodeId: 'n1' }, query: {} }),
  onBeforeRouteLeave: vi.fn(),
  onBeforeRouteUpdate: vi.fn(),
}))

vi.mock('@/composables/useRealtimeChannel', async () => {
  const actual = await vi.importActual<typeof RealtimeChannel>(
    '@/composables/useRealtimeChannel',
  )
  const { fakeRealtimeChannel } = await import('@/testing/realtimeChannel')
  return { ...actual, useRealtimeChannel: fakeRealtimeChannel }
})

vi.mock('@dt/three-core', async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeCore>()
  /** 编辑器三维场景测试替身。 */
  class FakeEditorScene {
    readonly setConfig = vi.fn()
    readonly setSelection = vi.fn()
    readonly setPickMode = vi.fn()
    readonly setNavigationMode = vi.fn()
    readonly setGizmoMode = vi.fn()
    readonly setValues = vi.fn()
    readonly setEffectSimulation = vi.fn()
    readonly isolatePart = vi.fn()
    readonly dispose = vi.fn()
    /**
     * 记录场景初始化选项以供测试触发视口拾取回调。
     * @param options 场景初始化选项
     */
    constructor(options: EditorSceneOptions) {
      seam.scene = options
    }
  }
  return { ...actual, EditorScene: FakeEditorScene }
})

/**
 * 构造包含单个孪生节点的大屏测试载荷。
 * @param config 初始孪生配置片段
 */
function payload(config: Partial<TwinConfig>): DashboardPayload {
  return {
    id: 'd1',
    projectId: 'p1',
    name: '测试大屏',
    description: null,
    designWidth: 1920,
    designHeight: 1080,
    rowVersion: 1,
    schemaVersion: 1,
    isPublic: false,
    chromeJson: {},
    themeJson: {},
    createdAt: '',
    updatedAt: '',
    nodes: [
      {
        id: 'n1',
        dashboardId: 'd1',
        parentId: null,
        clientKey: null,
        moduleType: 'twin-view',
        x: 0,
        y: 0,
        w: 100,
        h: 100,
        zIndex: 0,
        isVisible: true,
        configJson: { [TWIN_CONFIG_KEY]: config },
        bindings: [],
        createdAt: '',
        updatedAt: '',
      },
    ],
  }
}

/**
 * 挂载孪生编辑器并准备配置读取与位置拾取辅助方法。
 * @param config 初始孪生配置片段
 * @param bindings 初始节点绑定列表
 */
async function setup(
  config: Partial<TwinConfig> = {},
  bindings: BindingPayload[] = [],
) {
  const data = payload(config)
  data.nodes[0]?.bindings.push(...bindings)
  vi.spyOn(dashboardApi, 'getDashboard').mockResolvedValue(data)
  const wrapper = mount(TwinEditor, {
    global: {
      stubs: {
        AppShell: { template: '<div><slot name="actions" /><slot /></div>' },
        TwinConfigPreview: true,
        TwinRightPane: true,
        TwinOverlays: true,
        TwinBatchConfig: true,
      },
    },
  })
  await flushPromises()
  const viewport = wrapper.getComponent(TwinViewport)
  const left = wrapper.getComponent(TwinLeftPane)
  /** 读取左侧栏当前的孪生配置。 */
  const currentConfig = (): TwinConfig => left.props('config')
  /** 触发视口位置拾取回调并等待异步更新。 */
  const pick = async () => {
    if (seam.scene === null) throw new Error('视口未挂载')
    seam.scene.on.pickPosition([3, 2, 1])
    await flushPromises()
  }
  return { wrapper, viewport, left, currentConfig, pick }
}

enableAutoUnmount(afterEach)
beforeEach(() => {
  setActivePinia(createPinia())
  seam.scene = null
  localStorage.clear()
  vi.spyOn(Math, 'random').mockReturnValue(0.25)
})
afterEach(() => vi.restoreAllMocks())

/** 验证台账数据过期时视口显示过期提示且不使用静态文案冒充实时值。 */
it('台账过期时主编辑视口明确提示，静态文案不再冒充实时台账', async () => {
  const requestMock = vi
    .fn()
    .mockResolvedValueOnce({
      items: [
        {
          id: 't1',
          code: 'demo_heat_recovery',
          collect_mode: 'aggregate',
          collect_interval_ms: 300000,
        },
      ],
      page: 1,
      size: 200,
      total: 1,
    })
    .mockResolvedValueOnce({
      ts: '2020-01-01T00:00:00Z',
      values: {},
      computed: { heat: 5 },
    })
  vi.spyOn(apiClient, 'requestData').mockImplementation(requestMock)
  const { wrapper, viewport } = await setup(
    normalizeTwinConfig({
      panels: [
        {
          id: 'p1',
          fields: [{ key: 'heat', label: '余热', staticText: '100' }],
        },
      ],
    }),
    [
      {
        id: 'b1',
        nodeId: 'n1',
        fieldKey: 'panelValues[0].value',
        sourceKind: 'dataset',
        nodeKey: null,
        staticValueJson: null,
        computeJson: null,
        transformJson: null,
        detailJson: { datasetKey: 'ds:demo_heat_recovery:heat', range: {} },
        createdAt: '',
        updatedAt: '',
      },
    ],
  )
  expect(wrapper.text()).toContain('台账数据已过期，请检查台账采集与重算')
  expect(wrapper.text()).toContain('静态文案不代表当前台账读数')
  expect(viewport.props('values')?.panels).toEqual({})
})

/** 验证锚点与信息牌的拾取放置、取消与撤销契约。 */
describe.each([
  ['anchors', '锚点'],
  ['panels', '信息牌'],
] as const)('点击放置 %s', (kind, label) => {
  /** 验证拾取后才创建并选中新实体，且支持单步撤销与重做。 */
  it('点击添加后先引导放置，拾取后才创建并选中，一次撤销完全移除', async () => {
    const { wrapper, viewport, currentConfig, pick } = await setup()
    await wrapper.get(`[aria-label="新增${label}"]`).trigger('click')

    expect(currentConfig()[kind]).toEqual([])
    expect(viewport.props('pickMode')).toBe('position')
    expect(viewport.text()).toContain(`设置新${label}的位置`)
    await pick()

    const created = currentConfig()[kind][0]
    expect(created?.position).toEqual([3, 2, 1])
    expect(viewport.props('selection')).toEqual({ kind, id: created?.id })
    expect(viewport.props('pickMode')).toBeNull()
    await wrapper.get('[aria-label="撤销"]').trigger('click')
    expect(currentConfig()[kind]).toEqual([])
    expect(
      wrapper.get('[aria-label="撤销"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.get('[aria-label="重做"]').trigger('click')
    expect(currentConfig()[kind][0]?.position).toEqual([3, 2, 1])
  })

  /** 验证通过取消按钮或快捷键取消放置不会创建实体或产生撤销记录。 */
  it.each(['button', 'escape'] as const)(
    '%s 取消不会创建实体或留下撤销记录',
    async (cancel) => {
      const { wrapper, viewport, currentConfig, pick } = await setup()
      await wrapper.get(`[aria-label="新增${label}"]`).trigger('click')
      expect(viewport.props('pickMode')).toBe('position')
      if (cancel === 'button') {
        await viewport.get('.twin-viewport__pick-cancel').trigger('click')
      } else {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
        await flushPromises()
      }
      await pick()
      expect(currentConfig()[kind]).toEqual([])
      expect(viewport.props('pickMode')).toBeNull()
      expect(
        wrapper.get('[aria-label="撤销"]').attributes('disabled'),
      ).toBeDefined()
    },
  )

  /** 验证文件夹内新建实体同样先拾取并支持整笔撤销。 */
  it('文件夹内添加也先拾取，创建与归夹一次撤销', async () => {
    const { wrapper, viewport, currentConfig, pick } = await setup({
      folders: [{ id: 'folder', kind, name: '分组', itemIds: [] }],
    })
    await wrapper.get('[data-test="folder-add"]').trigger('click')
    expect(currentConfig()[kind]).toEqual([])
    expect(viewport.props('pickMode')).toBe('position')
    await pick()
    expect(currentConfig()[kind][0]?.position).toEqual([3, 2, 1])
    expect(currentConfig().folders[0]?.itemIds).toEqual([
      currentConfig()[kind][0]?.id,
    ])
    await wrapper.get('[aria-label="撤销"]').trigger('click')
    expect(currentConfig()[kind]).toEqual([])
    expect(currentConfig().folders[0]?.itemIds).toEqual([])
  })

  /** 验证待放置期间目标文件夹被删除时取消落点创建。 */
  it('等待放置时文件夹被删除，不把新实体落到根目录', async () => {
    const { wrapper, left, viewport, currentConfig, pick } = await setup({
      folders: [{ id: 'folder', kind, name: '分组', itemIds: [] }],
    })
    await wrapper.get('[data-test="folder-add"]').trigger('click')
    left.vm.$emit('removeFolder', 'folder')
    await pick()
    expect(currentConfig()[kind]).toEqual([])
    expect(currentConfig().folders).toEqual([])
    expect(viewport.props('pickMode')).toBeNull()
    await wrapper.get('[aria-label="撤销"]').trigger('click')
    expect(currentConfig().folders[0]?.id).toBe('folder')
  })
})

/** 验证切换新建实体类型时仅创建最后选中的实体。 */
it('切换新增种类后只创建最后选择的实体', async () => {
  const { wrapper, currentConfig, viewport, pick } = await setup()
  await wrapper.get('[aria-label="新增锚点"]').trigger('click')
  await wrapper.get('[aria-label="新增信息牌"]').trigger('click')
  expect(viewport.text()).toContain('设置新信息牌的位置')
  await pick()
  expect(currentConfig().anchors).toEqual([])
  expect(currentConfig().panels).toHaveLength(1)
})

/** 验证改为新增其他实体时会退出未完成的拾取放置状态。 */
it('改为新增其他实体时结束尚未完成的放置', async () => {
  const { wrapper, currentConfig, viewport, pick } = await setup()
  await wrapper.get('[aria-label="新增锚点"]').trigger('click')
  await wrapper.get('[aria-label="新增箭头"]').trigger('click')
  expect(viewport.props('pickMode')).toBeNull()
  await pick()
  expect(currentConfig().anchors).toEqual([])
  expect(currentConfig().arrows).toHaveLength(1)
})
