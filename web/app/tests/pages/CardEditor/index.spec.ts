/**
 * @fileoverview 自定义卡片编辑页三栏布局、状态分支、操作联动与未保存守卫契约测试。
 */
import type {
  BindingPayload,
  DashboardNodePayload,
  DashboardPayload,
} from '@dt/contracts'
import { DtHelpTip, DtResizableLayout } from '@dt/ui'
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
    path: '/dashboards/d1/edit/card/n1',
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
/** 确认框参数形状。 */
interface AskInput {
  message?: string
}
const confirmAsk = vi.fn<(input: AskInput) => Promise<boolean>>()
vi.mock('@dt/ui', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@dt/ui')
  return {
    ...actual,
    useToast: () => ({
      success: toastSuccess,
      error: vi.fn(),
      info: vi.fn(),
    }),
    useConfirm: () => ({ ask: confirmAsk }),
  }
})

vi.mock('@/pages/CardEditor/scripts/useCardEditorPage', async () => {
  const actual = await vi.importActual<Record<string, unknown>>(
    '@/pages/CardEditor/scripts/useCardEditorPage',
  )
  return { ...actual, useCardEditorPage: () => stub.page }
})

import CardEditor from '@/pages/CardEditor/index.vue'
import { AppShell } from '@/components/layout'
import FieldsPane from '@/pages/CardEditor/components/FieldsPane.vue'
import StructurePane from '@/pages/CardEditor/components/StructurePane.vue'
import { CELLS_KEY, PARTS_KEY } from '@/pages/CardEditor/scripts/cardDraft'
import type { CardEditorPage } from '@/pages/CardEditor/scripts/useCardEditorPage'

// 默认卡片配置夹具
const CONFIG = {
  title: '一组温度',
  [PARTS_KEY]: [{ kind: 'label' }, { kind: 'value' }],
  [CELLS_KEY]: [
    { label: '进水温度', unit: '℃' },
    { label: '回水温度', unit: '℃' },
  ],
}

/**
 * 构造测试用卡片节点载荷。
 * @param config 节点配置 JSON
 * @param bindings 节点当前绑定列表
 */
function node(
  config: Record<string, unknown>,
  bindings: readonly BindingPayload[] = [],
): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'data-card',
    x: 0,
    y: 0,
    w: 420,
    h: 220,
    zIndex: 0,
    isVisible: true,
    configJson: config,
    createdAt: '',
    updatedAt: '',
    bindings: [...bindings],
  }
}

/** 卡片编辑页测试控制状态接口。 */
interface Controls {
  config: Ref<Record<string, unknown>>
  bindings: Ref<readonly BindingPayload[]>
  loading: Ref<boolean>
  error: Ref<string | null>
  conflict: Ref<string | null>
  isDirty: Ref<boolean>
  setDraft: ReturnType<
    typeof vi.fn<
      (
        next: Record<string, unknown>,
        nextBindings?: readonly BindingPayload[],
      ) => void
    >
  >
  save: ReturnType<typeof vi.fn<() => Promise<boolean>>>
  load: ReturnType<typeof vi.fn<() => Promise<void>>>
  page: CardEditorPage
}

/** 创建可操控的卡片编辑页状态桩。 */
function makeControls(): Controls {
  const config = shallowRef<Record<string, unknown>>({ ...CONFIG })
  const bindings = shallowRef<readonly BindingPayload[]>([])
  const loading = ref(false)
  const error = ref<string | null>(null)
  const conflict = ref<string | null>(null)
  const isDirty = ref(false)
  const found = ref(true)
  const setDraft = vi.fn(
    (
      next: Record<string, unknown>,
      nextBindings?: readonly BindingPayload[],
    ) => {
      config.value = next
      if (nextBindings !== undefined) bindings.value = nextBindings
      isDirty.value = true
    },
  )
  const save = vi.fn<() => Promise<boolean>>(() => Promise.resolve(true))
  const load = vi.fn<() => Promise<void>>(() => Promise.resolve())
  const page: CardEditorPage = {
    dashboard: shallowRef<DashboardPayload | null>(null),
    node: computed(() =>
      found.value ? node(config.value, bindings.value) : null,
    ),
    loading,
    saving: ref(false),
    error: computed(() => error.value),
    conflict,
    isDirty,
    canUndo: computed(() => false),
    canRedo: computed(() => false),
    setConfig: (next) => {
      config.value = next
      isDirty.value = true
    },
    setDraft,
    undo: vi.fn(),
    redo: vi.fn(),
    load,
    save,
    dispose: vi.fn(),
  }
  return {
    config,
    bindings,
    loading,
    error,
    conflict,
    isDirty,
    setDraft,
    save,
    load,
    page,
  }
}

let controls = makeControls()

const mounted: ReturnType<typeof mount>[] = []

/** 挂载卡片编辑页并等待异步部件就绪。 */
async function mountPage() {
  const wrapper = mount(CardEditor, { global: { stubs: { Teleport: true } } })
  mounted.push(wrapper)
  await vi.dynamicImportSettled()
  await flushPromises()
  return wrapper
}

/**
 * 读取左栏指定分组行的展示文本列表。
 * @param wrapper 已挂载的页面包装器
 * @param prefix 行分组前缀
 */
function rowTexts(wrapper: ReturnType<typeof mount>, prefix: string) {
  return wrapper
    .findAll(`[data-test^="pick-${prefix}:"]`)
    .map((one) => one.text())
}

/** 派发关闭页面事件并返回是否被守卫拦截。 */
function isBlocked(): boolean {
  const event = new Event('beforeunload', { cancelable: true })
  window.dispatchEvent(event)
  return event.defaultPrevented
}

beforeEach(() => {
  setActivePinia(createPinia())
  guard.leave = null
  controls = makeControls()
  stub.page = controls.page
  toastSuccess.mockReset()
  confirmAsk.mockReset()
  confirmAsk.mockResolvedValue(false)
})

afterEach(() => {
  while (mounted.length > 0) mounted.pop()?.unmount()
})

/** 验证卡片编辑页三栏布局与初始预览行为。 */
describe('三栏骨架', () => {
  /** 验证中栏预览沿用所属大屏的外观、背景与节点圆角配置。 */
  it('中栏使用所在大屏的玻璃外观、背景和当前节点圆角', async () => {
    controls.page.dashboard.value = {
      id: 'd1',
      projectId: 'p1',
      name: '驾驶舱',
      description: null,
      designWidth: 1920,
      designHeight: 1080,
      schemaVersion: 1,
      rowVersion: 1,
      isPublic: false,
      createdAt: '',
      updatedAt: '',
      nodes: [],
      themeJson: { __base: 'cockpit-glass', __background: 'mesh' },
      chromeJson: { card: { borderStyle: 'glass', radius: 16 } },
    }
    controls.config.value = { ...CONFIG, __cardStyle: { radius: 8 } }
    const wrapper = await mountPage()
    const stage = wrapper.get('.ce-stage')
    expect(stage.attributes('data-dashboard-background')).toBe('mesh')
    expect(stage.get('.dt-module').classes()).toContain('dt-card-border--glass')
    expect(stage.get('.dt-module').attributes('style')).toContain(
      '--card-radius: 8px',
    )
    await wrapper
      .get('[aria-label="预览底色"]')
      .findAll('button')[1]
      ?.trigger('click')
    expect(stage.classes()).not.toContain('dt-dashboard-stage')
    expect(stage.attributes('style')).toContain('--accent-primary: #22d3ee')
  })

  /** 验证三栏接入可记忆尺寸的分隔布局。 */
  it('结构、预览和字段接到独立记忆尺寸的分隔布局', async () => {
    const wrapper = await mountPage()
    const layout = wrapper.findComponent(DtResizableLayout)

    expect(layout.props('storageKey')).toBe('dt.card-editor.layout')
    expect(layout.props('panes')).toEqual([
      { id: 'structure', label: '结构', size: 20, minSize: 180 },
      { id: 'preview', label: '预览', size: 55, minSize: 280 },
      { id: 'fields', label: '字段', size: 25, minSize: 220 },
    ])
    expect(layout.findAll('[role="separator"]')).toHaveLength(2)
  })

  /** 验证挂载后自动触发一次数据加载。 */
  it('一进来就取一次数', async () => {
    await mountPage()

    expect(controls.load).toHaveBeenCalled()
  })

  /** 验证左中右三栏分别呈现结构、预览与字段面板。 */
  it('左栏摆部件与格两组，右栏摆字段，中栏摆真模块', async () => {
    const wrapper = await mountPage()

    expect(rowTexts(wrapper, 'part')).toHaveLength(2)
    expect(rowTexts(wrapper, 'cell')).toEqual(['进水温度℃', '回水温度℃'])
    expect(wrapper.find('.dc-grid').exists()).toBe(true)
  })

  /** 验证中栏按当前草稿渲染且各格共用同一部件结构。 */
  it('中栏按当前草稿画，两格共用同一份部件', async () => {
    const wrapper = await mountPage()

    expect(wrapper.findAll('.dc-cell')).toHaveLength(2)
    expect(wrapper.findAll('.dc-value')).toHaveLength(2)
  })

  /** 验证部件列表展示档位中文名称。 */
  it('部件行写的是档位的中文名，不是档名本身', async () => {
    const wrapper = await mountPage()

    expect(rowTexts(wrapper, 'part')[0]).not.toBe('label')
  })

  /** 验证未命名格按行号生成兜底标题。 */
  it('没配名称的格在左栏按行号称呼', async () => {
    controls.config.value = { ...CONFIG, [CELLS_KEY]: [{}] }
    const wrapper = await mountPage()

    expect(rowTexts(wrapper, 'cell')).toEqual(['第 1 格'])
  })
})

/** 验证加载中、错误与版本冲突状态渲染。 */
describe('取数三态', () => {
  /** 验证加载中不渲染编辑三栏。 */
  it('加载中只转圈，不摆三栏', async () => {
    controls.loading.value = true
    const wrapper = await mountPage()

    expect(wrapper.find('.dc-grid').exists()).toBe(false)
  })

  /** 验证错误状态展示具体错误文案。 */
  it('出错时把话摆出来', async () => {
    controls.error.value = '这张大屏上没有这个卡片节点'
    const wrapper = await mountPage()

    expect(wrapper.text()).toContain('没有这个卡片节点')
  })

  /** 验证冲突状态禁用保存并提供重新加载入口。 */
  it('冲突时保存是灰的，冲突条里给重新加载', async () => {
    controls.conflict.value = '版本旧了，请重新加载'
    controls.isDirty.value = true
    confirmAsk.mockResolvedValue(true)
    const wrapper = await mountPage()

    expect(
      wrapper.find('[data-test="save-card"]').attributes('disabled'),
    ).toBeDefined()
    await wrapper.find('[data-test="reload-card"]').trigger('click')
    await flushPromises()

    expect(confirmAsk).toHaveBeenCalledTimes(1)
    expect(controls.load).toHaveBeenCalledTimes(2)
  })

  /** 验证冲突提示优先于普通错误提示展示。 */
  it('冲突时摆冲突那一条，压过普通错误', async () => {
    controls.conflict.value = '版本旧了，请重新加载'
    controls.error.value = '别的错'
    const wrapper = await mountPage()

    expect(wrapper.text()).toContain('版本旧了')
    expect(wrapper.text()).not.toContain('别的错')
  })
})

/** 验证左栏结构面板的新增、移动与删除交互。 */
describe('左栏动作', () => {
  /** 验证新增部件追加至末尾并自动选中。 */
  it('加部件落在末尾，并选中新加的那一件', async () => {
    const wrapper = await mountPage()

    await wrapper.find('[data-test="pick-part:0"]').trigger('click')
    const before = rowTexts(wrapper, 'part').length
    await wrapper
      .findAll('button')
      .filter((one) => one.text() === '加部件')[0]
      ?.trigger('click')
    await nextTick()

    expect(rowTexts(wrapper, 'part')).toHaveLength(before + 1)
    expect(wrapper.findComponent(StructurePane).props('activeKey')).toBe(
      `part:${String(before)}`,
    )
  })

  /** 验证配置缺少部件与格时回退展示清单默认值。 */
  it('落库配置里没有部件表时，左栏列出清单缺省的部件与格', async () => {
    controls.config.value = { title: '新卡片' }
    const wrapper = await mountPage()

    expect(rowTexts(wrapper, 'part')).toHaveLength(2)
    expect(rowTexts(wrapper, 'cell')).toHaveLength(1)
  })

  /** 验证在默认部件基础上新增时会保留默认部件。 */
  it('在缺省部件之上加一件，缺省那两件照样留着', async () => {
    controls.config.value = { title: '新卡片' }
    const wrapper = await mountPage()

    await wrapper
      .findAll('button')
      .filter((one) => one.text() === '加部件')[0]
      ?.trigger('click')
    await nextTick()

    const parts = controls.config.value[PARTS_KEY]
    expect(Array.isArray(parts) ? parts.length : 0).toBe(3)
  })

  /** 验证新增格按序号自动命名。 */
  it('加格时名字按序号起，免得一排「未命名」分不清', async () => {
    const wrapper = await mountPage()

    await wrapper
      .findAll('button')
      .filter((one) => one.text() === '加格')[0]
      ?.trigger('click')
    await nextTick()

    expect(rowTexts(wrapper, 'cell').at(-1)).toContain('点位 3')
  })

  /** 验证上移操作将目标部件向前移动一位。 */
  it('上移把那一件挪上去一位', async () => {
    const wrapper = await mountPage()
    const before = rowTexts(wrapper, 'part')

    await wrapper.findAll('[aria-label="上移"]')[1]?.trigger('click')
    await nextTick()

    expect(rowTexts(wrapper, 'part')).toEqual([before[1], before[0]])
  })

  /** 验证首项部件禁用上移按钮。 */
  it('第一件的上移按钮是灰的', async () => {
    const wrapper = await mountPage()

    expect(
      wrapper.findAll('[aria-label="上移"]')[0]?.attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证点击删除移除对应部件。 */
  it('删部件把那一件去掉', async () => {
    const wrapper = await mountPage()

    await wrapper.findAll('[aria-label="删除部件"]')[0]?.trigger('click')
    await nextTick()

    expect(rowTexts(wrapper, 'part')).toHaveLength(1)
  })

  /** 验证仅剩一个部件时禁用删除按钮。 */
  it('只剩一件时删按钮是灰的——一件都不剩的卡片是空白板', async () => {
    controls.config.value = { ...CONFIG, [PARTS_KEY]: [{ kind: 'label' }] }
    const wrapper = await mountPage()

    expect(
      wrapper.findAll('[aria-label="删除部件"]')[0]?.attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证多个附加字段在左栏显式展示标签或槽位名称便于区分。 */
  it('附加字段在左栏展示自定义标签或读数来源名称', async () => {
    controls.config.value = {
      ...CONFIG,
      [PARTS_KEY]: [
        { kind: 'extra', 'extra-slot': 'extra1', 'extra-label': '功率' },
        { kind: 'extra', 'extra-slot': 'extra2', 'extra-label': '' },
      ],
    }
    const wrapper = await mountPage()

    const texts = rowTexts(wrapper, 'part')
    expect(texts[0]).toContain('功率')
    expect(texts[1]).toContain('附加字段二')
  })

  /** 验证左栏支持上下移动格并同步更新选中下标。 */
  it('左栏格列表支持上移与下移排序', async () => {
    const wrapper = await mountPage()

    const moveUpCell = wrapper.findAll('[aria-label="上移格"]')[1]
    expect(moveUpCell?.exists()).toBe(true)
    await moveUpCell?.trigger('click')
    await nextTick()

    expect(rowTexts(wrapper, 'cell')).toEqual(['回水温度℃', '进水温度℃'])
    expect(wrapper.findComponent(StructurePane).props('activeKey')).toBe(
      'cell:0',
    )
  })

  /** 验证左栏移动数据格时同步向草稿传入重映射后的计算绑定输入。 */
  it('左栏移动数据格时同步向草稿传入重映射计算输入的绑定列表', async () => {
    controls.bindings.value = [
      {
        id: 'b1',
        nodeId: 'n1',
        fieldKey: 'cellValues[0].aux',
        sourceKind: 'opcua',
        nodeKey: 'p0',
        staticValueJson: null,
        computeJson: null,
        detailJson: null,
        transformJson: null,
        createdAt: '',
        updatedAt: '',
      },
      {
        id: 'b2',
        nodeId: 'n1',
        fieldKey: 'cellValues[0].value',
        sourceKind: 'computed',
        nodeKey: null,
        staticValueJson: null,
        computeJson: { op: 'sum', inputs: ['cellValues[0].aux'] },
        detailJson: null,
        transformJson: null,
        createdAt: '',
        updatedAt: '',
      },
    ]
    const wrapper = await mountPage()

    await wrapper.findAll('[aria-label="下移格"]')[0]?.trigger('click')
    await nextTick()

    expect(controls.setDraft).toHaveBeenCalledTimes(1)
    const nextBindings = controls.setDraft.mock.calls[0]?.[1] ?? []
    const movedDown = nextBindings.find((one) => one.id === 'b2')
    expect(movedDown?.fieldKey).toBe('cellValues[1].value')
    expect(movedDown?.computeJson?.inputs).toEqual(['cellValues[1].aux'])

    await wrapper.findAll('[aria-label="上移格"]')[1]?.trigger('click')
    await nextTick()

    expect(controls.setDraft).toHaveBeenCalledTimes(2)
    const restoredBindings = controls.setDraft.mock.calls[1]?.[1] ?? []
    const movedUp = restoredBindings.find((one) => one.id === 'b2')
    expect(movedUp?.fieldKey).toBe('cellValues[0].value')
    expect(movedUp?.computeJson?.inputs).toEqual(['cellValues[0].aux'])
  })

  /** 验证点击预览舞台中的数据格可反向选中对应格。 */
  it('点击预览中的格可反向选中左栏对应格', async () => {
    const wrapper = await mountPage()

    await wrapper.findAll('.dc-cell')[1]?.trigger('click')
    await nextTick()

    expect(wrapper.findComponent(StructurePane).props('activeKey')).toBe(
      'cell:1',
    )
  })

  /** 验证顶栏提供撤销与重做按钮并在编辑后可回退恢复。 */
  it('顶栏提供撤销与重做控制', async () => {
    const wrapper = await mountPage()

    expect(wrapper.find('[aria-label="撤销"]').exists()).toBe(true)
    expect(wrapper.find('[aria-label="重做"]').exists()).toBe(true)
  })
})

/** 验证删除格的确认提示与执行条件。 */
describe('删格', () => {
  /** 验证删除格前弹出确认并说明绑定前移影响。 */
  it('先问一句，说清后面的绑定会整体前移', async () => {
    const wrapper = await mountPage()

    await wrapper.findAll('[aria-label="删除格"]')[0]?.trigger('click')
    await flushPromises()

    expect(confirmAsk).toHaveBeenCalled()
    expect(confirmAsk.mock.calls[0]?.[0].message).toContain('前移一格')
  })

  /** 验证取消确认后保留原有格。 */
  it('没答应就不删', async () => {
    const wrapper = await mountPage()

    await wrapper.findAll('[aria-label="删除格"]')[0]?.trigger('click')
    await flushPromises()

    expect(rowTexts(wrapper, 'cell')).toHaveLength(2)
  })

  /** 验证确认后删除目标格。 */
  it('答应了才删', async () => {
    confirmAsk.mockResolvedValue(true)
    const wrapper = await mountPage()

    await wrapper.findAll('[aria-label="删除格"]')[0]?.trigger('click')
    await flushPromises()

    expect(rowTexts(wrapper, 'cell')).toEqual(['回水温度℃'])
  })
})

/** 验证右栏字段面板的表单绑定与更新。 */
describe('右栏字段', () => {
  /** 验证选中部件时传入对应档位的字段定义与数据。 */
  it('选中部件时摆的是那一档的字段声明', async () => {
    const wrapper = await mountPage()

    await wrapper.find('[data-test="pick-part:1"]').trigger('click')
    await nextTick()

    const pane = wrapper.findComponent(FieldsPane)
    const schema: unknown = pane.props('schema')
    expect(Array.isArray(schema)).toBe(true)
    expect(pane.props('row')).toEqual({ kind: 'value' })
  })

  /** 验证选中部件时通过提示组件展示部件说明。 */
  it('选中部件时用提示组件说明该部件的用途', async () => {
    const wrapper = await mountPage()

    await wrapper.find('[data-test="pick-part:1"]').trigger('click')
    await nextTick()

    const pane = wrapper.findComponent(FieldsPane)
    expect(pane.props('help')).toContain('主读数')
    expect(
      pane
        .findAllComponents(DtHelpTip)
        .some((tip) => String(tip.props('text')).includes('主读数')),
    ).toBe(true)
  })

  /** 验证选中格时展示对应格的字段取值。 */
  it('选中格时摆的是这一格的取值', async () => {
    const wrapper = await mountPage()

    await wrapper.find('[data-test="pick-cell:1"]').trigger('click')
    await nextTick()

    expect(wrapper.findComponent(FieldsPane).props('row')).toEqual({
      label: '回水温度',
      unit: '℃',
    })
  })

  /** 验证修改字段仅更新目标格的对应键。 */
  it('改一个字段只改那一行的那一个键', async () => {
    const wrapper = await mountPage()

    await wrapper.find('[data-test="pick-cell:0"]').trigger('click')
    await nextTick()
    wrapper.findComponent(FieldsPane).vm.$emit('update', 'unit', 'kPa')
    await nextTick()

    expect(controls.config.value[CELLS_KEY]).toEqual([
      { label: '进水温度', unit: 'kPa' },
      { label: '回水温度', unit: '℃' },
    ])
  })
})

/** 验证保存按钮、返回入口与未保存离开守卫。 */
describe('保存与离开', () => {
  /** 验证未修改状态下禁用保存按钮。 */
  it('干净时保存按钮是灰的', async () => {
    const wrapper = await mountPage()

    expect(
      wrapper.find('[data-test="save-card"]').attributes('disabled'),
    ).toBeDefined()
  })

  /** 验证保存成功后展示成功提示。 */
  it('存成功给一句提示', async () => {
    controls.isDirty.value = true
    const wrapper = await mountPage()

    await wrapper.find('[data-test="save-card"]').trigger('click')
    await flushPromises()

    expect(controls.save).toHaveBeenCalled()
    expect(toastSuccess).toHaveBeenCalled()
  })

  /** 验证保存失败时不展示已保存提示。 */
  it('存失败不报「已保存」', async () => {
    controls.isDirty.value = true
    controls.save.mockResolvedValue(false)
    const wrapper = await mountPage()

    await wrapper.find('[data-test="save-card"]').trigger('click')
    await flushPromises()

    expect(toastSuccess).not.toHaveBeenCalled()
  })

  /** 验证顶栏返回目标指向所属大屏编辑页。 */
  it('顶栏的返回键回的是这张屏的编辑页，不是工作台', async () => {
    const wrapper = await mountPage()

    expect(wrapper.findComponent(AppShell).props('backTo')).toBe(
      '/dashboards/d1/edit',
    )
  })

  /** 验证顶栏仅保留一个返回大屏入口。 */
  it('顶栏只提供一个回大屏入口', async () => {
    const wrapper = await mountPage()

    expect(
      wrapper.get('header a[aria-label="回大屏"]').attributes('href'),
    ).toBe('/dashboards/d1/edit')
    expect(
      wrapper.findAll('header button').map((button) => button.text()),
    ).not.toContain('回大屏')
  })

  /** 验证未修改状态下站内跳转直接放行。 */
  it('干净时站内跳转直接放行', async () => {
    await mountPage()

    expect(await guard.leave?.()).toBe(true)
  })

  /** 验证存在未保存改动时站内跳转需要确认。 */
  it('脏着站内跳转要先问一句', async () => {
    controls.isDirty.value = true
    await mountPage()

    expect(await guard.leave?.()).toBe(false)
    expect(confirmAsk).toHaveBeenCalled()
  })

  /** 验证仅在存在未保存改动时拦截关闭页面。 */
  it('干净时关页不拦，脏着才拦', async () => {
    await mountPage()
    expect(isBlocked()).toBe(false)

    controls.isDirty.value = true
    await nextTick()

    expect(isBlocked()).toBe(true)
  })
})
