/**
 * @fileoverview 运行态预览画中画契约测试，覆盖开关、缩放比例、配置注入、降级提示与实时读数联动。
 */
import type {
  BindingView,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { __resetProviders } from '@dt/datasources'
import { getModule, registerModule } from '@dt/modules'
import { useRuntimeData } from '@dt/runtime'
import { TWIN_2D_CONFIG_KEY, normalizeTwin2dConfig } from '@dt/twin2d'
import type { Twin2dConfig } from '@dt/twin2d'
import { mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h } from 'vue'
import type { PropType } from 'vue'

import { installDashboardModules } from '@/bootstrap/dashboard'
import Twin2dRuntimePreview from '@/pages/Twin2dEditor/components/Twin2dRuntimePreview.vue'
import { useTwin2dLiveValues } from '@/pages/Twin2dEditor/scripts/useTwin2dLiveValues'

/** 实时点位样本回调签名。 */
type PointListener = (nodeKey: string, sample: unknown) => void

/** 向订阅回调派发模拟实时点位数据。 */
let emit: PointListener = () => undefined

vi.mock('@/composables/useRealtimeChannel', () => ({
  useRealtimeChannel: () => ({ subscribe: () => () => undefined }),
}))

vi.mock('@/runtime/pointStream', () => ({
  createPointSubscribe:
    (_channel: unknown, topicOf: () => string | null) =>
    (_keys: readonly string[], onValue: PointListener) => {
      if (topicOf() === null) return () => undefined
      emit = onValue
      return () => undefined
    },
}))

// 声明了子编辑器的测试模块清单
const DECLARED: ModuleManifest = {
  type: 'x-declared',
  displayName: '声明了子编辑器的模块',
  category: '孪生',
  defaultSize: { width: 1280, height: 480 },
  configSchema: [],
  bindings: [],
  subEditor: {
    configKey: 'painted',
    routeName: 'twin-2d-editor',
    label: '打开 2D 孪生编辑器',
  },
  component: () => Promise.resolve({ default: {} }),
}

// 未声明子编辑器的测试模块清单
const UNDECLARED: ModuleManifest = {
  type: 'x-undeclared',
  displayName: '没声明子编辑器的模块',
  category: '孪生',
  defaultSize: { width: 1280, height: 480 },
  configSchema: [],
  bindings: [],
  component: () => Promise.resolve({ default: {} }),
}

installDashboardModules()
registerModule(DECLARED)
registerModule(UNDECLARED)

// 测试用 2D 孪生草稿配置
const DRAFT = normalizeTwin2dConfig({
  canvas: { width: 800, height: 600 },
  nodes: [
    { id: 'n-hx', styleId: 'heat-exchanger', x: 10, y: 10, label: '换热站' },
  ],
})

// 测试用 OPC UA 实时绑定项
const BOUND: BindingView = {
  id: 'b1',
  fieldKey: 'nodeValues[0].value',
  sourceKind: 'opcua',
  nodeKey: 'src-1:PT101',
  staticValueJson: null,
  computeJson: null,
  transformJson: null,
  detailJson: null,
}

// 模拟实时点位正常读数样本
const READING = {
  state: 'ok' as const,
  value: 3.5,
  timestampMs: 7,
  quality: 'good' as const,
}

/**
 * 构造测试用大屏节点载荷。
 * @param overrides 需要覆盖的节点字段
 */
function node(
  overrides: Partial<DashboardNodePayload> = {},
): DashboardNodePayload {
  return {
    id: 'n1',
    dashboardId: 'd1',
    parentId: null,
    clientKey: null,
    moduleType: 'x-declared',
    x: 0,
    y: 0,
    w: 1280,
    h: 480,
    zIndex: 1,
    isVisible: true,
    configJson: { title: '余热系统', painted: { version: 1, nodes: [] } },
    bindings: [],
    createdAt: '',
    updatedAt: '',
    ...overrides,
  }
}

// 渲染绑定求值结果的模块渲染替身组件
const RendererStub = defineComponent({
  name: 'ModuleRenderer',
  props: {
    moduleType: { type: String, default: '' },
    config: {
      type: Object as PropType<Record<string, unknown>>,
      default: null,
    },
    bindings: { type: Array as PropType<BindingView[]>, default: null },
    nodeId: { type: String, default: '' },
    getManifest: {
      type: Function as PropType<(type: string) => ModuleManifest | undefined>,
      default: null,
    },
  },
  /** 返回渲染绑定求值 JSON 的渲染函数。 */
  setup() {
    const runtime = useRuntimeData()
    return () =>
      h(
        'span',
        { 'data-test': 'renderer-slot' },
        JSON.stringify(runtime.readBinding()(BOUND, {})),
      )
  },
})

/** 预览组件测试覆写属性接口。 */
interface PreviewProps {
  node?: DashboardNodePayload | null
  config?: Twin2dConfig | null
  bindings?: readonly BindingView[]
}

/**
 * 在装配了实时读数上下文的宿主组件中挂载预览组件。
 * @param props 需要覆盖的预览属性
 * @param isStubbed 是否使用模块渲染替身
 */
function mountHost(props: PreviewProps = {}, isStubbed = true) {
  const given = {
    node: props.node === undefined ? node() : props.node,
    config: props.config === undefined ? DRAFT : props.config,
    bindings: props.bindings ?? [],
  }
  const host = defineComponent({
    /** 装配实时读数状态并渲染预览组件。 */
    setup() {
      const live = useTwin2dLiveValues(
        () => given.node?.dashboardId ?? '',
        () => given.bindings,
      )
      return () => h(Twin2dRuntimePreview, { ...given, live })
    },
  })
  const stubs = isStubbed ? { ModuleRenderer: RendererStub } : {}
  return mount(host, { global: { stubs } })
}

/**
 * 使用渲染替身挂载预览组件。
 * @param props 需要覆盖的预览属性
 */
function mountPreview(props: PreviewProps = {}) {
  return mountHost(props)
}

/**
 * 挂载并展开运行态预览浮窗。
 * @param props 需要覆盖的预览属性
 */
async function opened(props: PreviewProps = {}) {
  const wrapper = mountPreview(props)
  await wrapper.get('[data-test="open-preview"]').trigger('click')
  return wrapper
}

/**
 * 获取预览内部挂载的 ModuleRenderer 组件实例。
 * @param wrapper 已挂载的宿主包装器
 */
function rendererOf(wrapper: ReturnType<typeof mountPreview>) {
  return wrapper.getComponent({ name: 'ModuleRenderer' })
}

beforeEach(() => {
  __resetProviders()
  emit = () => undefined
})

/** 验证预览浮窗的打开与关闭行为。 */
describe('开关', () => {
  /** 验证预览默认收起且不挂载运行态渲染。 */
  it('缺省收着，一格运行态渲染都不挂', () => {
    const wrapper = mountPreview()

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
  })

  /** 验证点击打开后挂载运行态预览框。 */
  it('点开才挂上运行态渲染', async () => {
    const wrapper = await opened()

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(true)
  })

  /** 验证点击关闭后卸载运行态预览框。 */
  it('关掉就卸下来', async () => {
    const wrapper = await opened()

    await wrapper.get('[data-test="close-preview"]').trigger('click')

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
  })
})

/** 验证预览框尺寸比例、缩放挡位与大屏尺寸展示。 */
describe('比例', () => {
  /** 验证预览框按大屏节点实际宽高比缩放。 */
  it('框按大屏格子的宽高比缩，不是按一个固定比例', async () => {
    const wrapper = await opened()

    const style = wrapper.get('[data-test="preview-box"]').attributes('style')
    expect(style).toContain('width: 320px')
    expect(style).toContain('height: 120px')
  })

  /** 验证竖向比例节点同样保持真实宽高比。 */
  it('竖长的格子照样按它自己的比例', async () => {
    const wrapper = await opened({ node: node({ w: 400, h: 800 }) })

    const style = wrapper.get('[data-test="preview-box"]').attributes('style')
    expect(style).toContain('width: 110px')
    expect(style).toContain('height: 220px')
  })

  /** 验证放大档位维持相同宽高比。 */
  it('放大档还是同一个比例，只是更大', async () => {
    const wrapper = await opened()

    await wrapper.get('[data-test="toggle-wide"]').trigger('click')

    const style = wrapper.get('[data-test="preview-box"]').attributes('style')
    expect(style).toContain('width: 760px')
    expect(style).toContain('height: 285px')
  })

  /** 验证内部舞台保持设计像素尺寸并整体缩放。 */
  it('里层按设计像素铺开，再整体缩到框那么大', async () => {
    const wrapper = await opened()

    const style = wrapper.get('.twin2d-preview__stage').attributes('style')
    expect(style).toContain('width: 1280px')
    expect(style).toContain('height: 480px')
    expect(style).toContain('scale(0.25)')
  })

  /** 验证工具条展示目标大屏尺寸信息。 */
  it('条上写着这块在大屏上占多大', async () => {
    const wrapper = await opened()

    expect(wrapper.text()).toContain('1280 × 480')
  })
})

/** 验证传递给目标模块渲染器的配置、类型与绑定参数。 */
describe('喂给模块的那一袋', () => {
  /** 验证草稿注入清单声明的子编辑器配置键。 */
  it('草稿注回清单声明的那个键，其余配置原样带上', async () => {
    const wrapper = await opened()

    expect(rendererOf(wrapper).props('config')).toEqual({
      title: '余热系统',
      painted: DRAFT,
    })
  })

  /** 验证渲染器接收到的模块类型取自节点定义。 */
  it('模块类型来自节点行，不是这一页写死的', async () => {
    const wrapper = await opened({ node: node({ moduleType: 'x-undeclared' }) })

    expect(rendererOf(wrapper).props('moduleType')).toBe('x-undeclared')
  })

  /** 验证未声明子编辑器时回退注入默认配置键。 */
  it('清单没声明子编辑器时，注回的是本页读写用的那个键', async () => {
    const wrapper = await opened({ node: node({ moduleType: 'x-undeclared' }) })

    expect(rendererOf(wrapper).props('config')).toEqual({
      title: '余热系统',
      painted: { version: 1, nodes: [] },
      [TWIN_2D_CONFIG_KEY]: DRAFT,
    })
  })

  /** 验证绑定列表与节点 ID 完整透传给模块渲染器。 */
  it('绑定与节点 id 一并透传，联动与 meta 才认得出这一格', async () => {
    const wrapper = await opened({ bindings: [BOUND] })

    expect(rendererOf(wrapper).props('bindings')).toEqual([BOUND])
    expect(rendererOf(wrapper).props('nodeId')).toBe('n1')
  })
})

/** 验证缺少模块、尺寸、配置或节点时的阻断提示。 */
describe('预览不了的时候', () => {
  /** 验证模块未注册时显示不支持预览提示。 */
  it('模块没注册就直说，不留一块空白', async () => {
    const wrapper = await opened({ node: node({ moduleType: 'x-missing' }) })

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
    expect(wrapper.get('[data-test="preview-blocked"]').text()).toContain(
      '暂不支持预览',
    )
  })

  /** 验证缺少大屏尺寸时显示阻断提示。 */
  it('大屏上取不到尺寸时也直说', async () => {
    const wrapper = await opened({ node: node({ w: 0 }) })

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="preview-blocked"]').exists()).toBe(true)
  })

  /** 验证配置缺失时显示阻断提示。 */
  it('配置还没读出来时也直说', async () => {
    const wrapper = await opened({ config: null })

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
    expect(wrapper.find('[data-test="preview-blocked"]').exists()).toBe(true)
  })

  /** 验证节点缺失时不显示伪造尺寸。 */
  it('节点还没读出来时连尺寸读数都不编一个', async () => {
    const wrapper = await opened({ node: null })

    expect(wrapper.find('[data-test="preview-box"]').exists()).toBe(false)
    expect(wrapper.text()).not.toContain('×')
  })
})

/** 验证预览实时数据链路及状态提示文案。 */
describe('取数与运行态同源', () => {
  /** 验证未收到快照时读数状态为等待中。 */
  it('还没收到快照时模块读到的是「在等」，不是一个空值', async () => {
    const wrapper = await opened({ bindings: [BOUND] })

    expect(wrapper.get('[data-test="renderer-slot"]').text()).toBe(
      JSON.stringify({ state: 'pending' }),
    )
  })

  /** 验证收到推送样本后模块立即读到最新值。 */
  it('推来一帧之后模块当场读到那个值', async () => {
    const wrapper = await opened({ bindings: [BOUND] })

    emit('src-1:PT101', READING)
    await wrapper.vm.$nextTick()

    expect(wrapper.get('[data-test="renderer-slot"]').text()).toBe(
      JSON.stringify({ state: 'ok', value: 3.5, timestampMs: 7 }),
    )
  })

  /** 验证有绑定但暂无数据时提示等待中与计数。 */
  it('绑了点位却没数时说清是在等，并报出等着几个', async () => {
    const wrapper = await opened({ bindings: [BOUND] })

    const line = wrapper.get('[data-test="preview-live"]')
    expect(line.text()).toContain('暂未收到点位读数')
    expect(line.text()).toContain('0/1')
    expect(line.attributes('data-state')).toBe('waiting')
  })

  /** 验证收到实时读数后状态切换为 live 并更新计数。 */
  it('收到之后改口说在推', async () => {
    const wrapper = await opened({ bindings: [BOUND] })

    emit('src-1:PT101', READING)
    await wrapper.vm.$nextTick()

    const line = wrapper.get('[data-test="preview-live"]')
    expect(line.text()).toContain('1/1')
    expect(line.attributes('data-state')).toBe('live')
  })

  /** 验证无实时绑定时显示空闲提示。 */
  it('一条实时绑定都没有时说的是「没绑」，不报比例', async () => {
    const wrapper = await opened()

    const line = wrapper.get('[data-test="preview-live"]')
    expect(line.text()).toBe('当前图未绑定实时点位')
    expect(line.attributes('data-state')).toBe('idle')
  })
})

/** 验证预览实际复用运行态模块渲染链路。 */
describe('挂的确实是运行态那条链', () => {
  /** 挂载真实模块渲染组件并等待预览内容渲染完成。 */
  async function mountReal() {
    const wrapper = mountHost(
      {
        node: node({
          moduleType: 'twin-2d-view',
          configJson: { title: '余热系统' },
        }),
      },
      false,
    )
    await wrapper.get('[data-test="open-preview"]').trigger('click')
    await vi.waitFor(() => {
      expect(wrapper.find('[data-test="preview-box"]').text()).not.toBe('')
    })
    return wrapper
  }

  /** 验证渲染结果包含模块自带的标题条。 */
  it('模块自己的标题条也画出来了，不是只画一张图', async () => {
    const wrapper = await mountReal()

    expect(wrapper.text()).toContain('余热系统')
  })

  /** 验证渲染内容来源于内存中的草稿配置。 */
  it('画的是内存里的草稿，不是节点上存量的那一份', async () => {
    const wrapper = await mountReal()

    expect(wrapper.text()).toContain('换热站')
  })

  /** 验证已注册模块的清单配置键与编辑器默认键一致。 */
  it('真清单声明的键就是本页读写的那个键，退路因此走不到', () => {
    expect(getModule('twin-2d-view')?.subEditor?.configKey).toBe(
      TWIN_2D_CONFIG_KEY,
    )
  })
})
