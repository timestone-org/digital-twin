/** @fileoverview 验证模块渲染器的属性装配、状态浮层与陈旧角标策略、失败边界隔离及模块导出兼容。 */
import type { BindingPayload, ModuleConnectionState } from '@dt/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { defineComponent, h, nextTick, ref, type PropType } from 'vue'
import { describe, expect, it } from 'vitest'

import ModuleRenderer from '../src/ModuleRenderer.vue'
import type { BindingValueReader } from '../src/moduleValues'
import { provideRuntimeData } from '../src/runtimeData'
import {
  asAsyncModule,
  fakeBinding,
  fakeCatalog,
  fakeManifest,
  fakeModuleComponent,
} from '../src/testing/fixtures'

let chunkAttempts = 0

const simple = fakeManifest({
  type: 'simple',
  configSchema: [
    { key: 'title', label: '标题', type: 'string', default: '缺省标题' },
  ],
  bindings: [{ key: 'power', label: '功率', dataType: 'number' }],
  component: () => asAsyncModule(fakeModuleComponent({ mark: 'seen' })),
})

const strict = fakeManifest({
  type: 'strict',
  bindings: [
    { key: 'power', label: '功率', dataType: 'number', isRequired: true },
  ],
  component: () => asAsyncModule(fakeModuleComponent({ mark: 'seen' })),
})

const boom = fakeManifest({
  type: 'boom',
  component: () =>
    asAsyncModule(
      fakeModuleComponent({ mark: 'boom', throws: '模块内部炸了' }),
    ),
})

/** 抛了一个没有消息的异常：占位仍要成立，不许因此渲染出一行空白。 */
const silentBoom = fakeManifest({
  type: 'silent-boom',
  component: () =>
    asAsyncModule(fakeModuleComponent({ mark: 'silent', throws: '' })),
})

const brokenChunk = fakeManifest({
  type: 'broken-chunk',
  component: () => {
    chunkAttempts += 1
    return Promise.reject(new Error('chunk 拉不下来'))
  },
})

/** 真 `import()` 交出来的形状：带模块标记的命名空间对象。 */
const namespaced = fakeManifest({
  type: 'namespaced',
  component: () =>
    Promise.resolve({
      default: fakeModuleComponent({ mark: 'namespaced' }),
      [Symbol.toStringTag]: 'Module',
    }),
})

/** 自报「逐格状态我自己交代」的多点位模块。 */
const owns = fakeManifest({
  type: 'owns-status',
  bindings: [{ key: 'power', label: '功率', dataType: 'number' }],
  ownsStatusDisplay: true,
  component: () => asAsyncModule(fakeModuleComponent({ mark: 'owns' })),
})

/** 同上，但必绑：`unbound` 那一档仍归浮层。 */
const ownsStrict = fakeManifest({
  type: 'owns-strict',
  bindings: [
    { key: 'power', label: '功率', dataType: 'number', isRequired: true },
  ],
  ownsStatusDisplay: true,
  component: () => asAsyncModule(fakeModuleComponent({ mark: 'owns' })),
})

/** 只在 `config.bad === true` 时抛：验改对配置之后能不能自己恢复。 */
const picky = fakeManifest({
  type: 'picky',
  component: () =>
    asAsyncModule(
      defineComponent({
        name: 'PickyModule',
        props: {
          config: {
            type: Object as PropType<Record<string, unknown>>,
            required: true,
          },
        },
        /**
         * 初始化条件抛错测试组件渲染函数。
         * @param props 组件属性
         */
        setup(props) {
          return () => {
            if (props.config.bad === true) throw new Error('配置不合法')
            return h('div', { class: 'picky' })
          }
        },
      }),
    ),
})

const catalog = fakeCatalog([
  picky,
  simple,
  strict,
  boom,
  silentBoom,
  brokenChunk,
  namespaced,
  owns,
  ownsStrict,
])

/** 返回待首帧状态的测试读取器。 */
const PENDING_READER: BindingValueReader = () => ({ state: 'pending' })

/** 单格渲染配置说明。 */
interface Cell {
  /** 模块类型标识。 */
  moduleType: string
  /** 可选模块配置。 */
  config?: Record<string, unknown>
  /** 可选数据绑定列表。 */
  bindings?: readonly BindingPayload[]
  /** 是否省略配置与绑定属性。 */
  bare?: boolean
}

/** 模拟实时通道连接状态引用。 */
const channelState = ref<ModuleConnectionState>('open')
let isWired = false

const Host = defineComponent({
  name: 'RendererHost',
  props: {
    cells: { type: Array as PropType<readonly Cell[]>, required: true },
    reader: {
      type: Function as PropType<BindingValueReader>,
      required: true,
    },
  },
  /**
   * 注入测试运行时数据并渲染全部测试单元格。
   * @param props 宿主组件属性
   */
  setup(props) {
    provideRuntimeData(
      isWired
        ? {
            readBinding: () => props.reader,
            connectionState: () => channelState.value,
          }
        : { readBinding: () => props.reader },
    )
    return () => h('div', props.cells.map(toCell))
  },
})

/**
 * 将单格测试配置渲染为模块渲染器虚拟节点。
 * @param cell 单元格配置
 */
function toCell(cell: Cell) {
  if (cell.bare === true) {
    return h(ModuleRenderer, {
      moduleType: cell.moduleType,
      getManifest: catalog,
    })
  }
  return h(ModuleRenderer, {
    moduleType: cell.moduleType,
    config: cell.config ?? {},
    bindings: cell.bindings ?? [],
    nodeId: 'node-1',
    getManifest: catalog,
  })
}

/**
 * 挂载不注入连接状态的测试宿主组件。
 * @param cells 待渲染单元格列表
 * @param reader 绑定值读取器
 */
function mountCells(cells: readonly Cell[], reader = PENDING_READER) {
  isWired = false
  return mount(Host, { props: { cells, reader } })
}

/**
 * 挂载注入实时连接状态的测试宿主组件。
 * @param cells 待渲染单元格列表
 * @param state 初始通道连接状态
 * @param reader 绑定值读取器
 */
function mountWired(
  cells: readonly Cell[],
  state: ModuleConnectionState,
  reader = OK_READER,
) {
  isWired = true
  channelState.value = state
  return mount(Host, { props: { cells, reader } })
}

// 测试用功率数据绑定
const POWER_BINDING = fakeBinding({
  id: 'b1',
  fieldKey: 'power',
  sourceKind: 'opcua',
})

/** 返回正常数值的测试读取器。 */
const OK_READER: BindingValueReader = () => ({
  state: 'ok',
  value: 42,
  timestampMs: 1700,
})

/** 验证配置、绑定值与元信息正确装配到目标模块。 */
describe('三件套的装配', () => {
  /** 验证配置由清单默认值铺底并允许用户配置覆盖。 */
  it('config 是清单缺省铺底、用户配置覆盖', async () => {
    const wrapper = mountCells([{ moduleType: 'simple', config: { pad: 20 } }])
    await flushPromises()

    expect(wrapper.get('.seen').attributes('data-config')).toBe(
      '{"title":"缺省标题","pad":20}',
    )
  })

  /** 验证模块收到求值后的绑定值映射。 */
  it('values 是求值后的绑定值', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      OK_READER,
    )
    await flushPromises()

    expect(wrapper.get('.seen').attributes('data-values')).toBe('{"power":42}')
  })

  /** 验证模块收到包含状态、节点标识与采样时刻的元信息。 */
  it('meta 带着状态、节点身份与取值时刻', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      OK_READER,
    )
    await flushPromises()

    expect(wrapper.get('.seen').attributes('data-meta')).toBe(
      '{"status":"connected","nodeId":"node-1","valueTimeMs":1700}',
    )
  })

  /** 验证未传入配置与绑定时模块仍可按默认状态正常渲染。 */
  it('不给配置与绑定时照常渲染，模块拿到两个空袋子', async () => {
    const wrapper = mountCells([{ moduleType: 'simple', bare: true }])
    await flushPromises()

    expect(wrapper.get('.seen').attributes('data-values')).toBe('{}')
    expect(wrapper.get('.seen').attributes('data-config')).toBe(
      '{"title":"缺省标题"}',
    )
  })

  /** 验证连接正常态下不渲染状态浮层。 */
  it('正常态不盖状态浮层', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      OK_READER,
    )
    await flushPromises()

    expect(wrapper.find('.dt-module-status').exists()).toBe(false)
  })
})

/** 验证不同数据状态下的状态浮层展示规则。 */
describe('状态的交代', () => {
  /** 验证等待首帧时显示加载态遮罩浮层。 */
  it('还在等首帧时盖一层加载态', async () => {
    const wrapper = mountCells([
      { moduleType: 'simple', bindings: [POWER_BINDING] },
    ])
    await flushPromises()

    expect(wrapper.get('.dt-module-status--cover').text()).toContain('加载中')
  })

  /** 验证正常旧值数据不渲染状态浮层。 */
  it('很久没变的值照常显示，正常态什么都不画', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      () => ({ state: 'ok', value: 42, timestampMs: 1_700_000_000_000 }),
    )
    await flushPromises()

    expect(wrapper.find('.dt-module-status').exists()).toBe(false)
    expect(wrapper.find('.seen').exists()).toBe(true)
  })

  /** 验证缺少必绑来源时显示未绑定提示浮层。 */
  it('必绑槽没配来源时说的是没绑，不是没数据', async () => {
    const wrapper = mountCells([{ moduleType: 'strict' }])
    await flushPromises()

    expect(wrapper.get('.dt-module-status--cover').text()).toContain(
      '未绑定数据来源',
    )
  })

  /** 验证绑定读取出错时展示具体错误原因文案。 */
  it('取不到时把原因摆出来，不静默留白', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      () => ({ state: 'error', message: '归档服务超时' }),
    )
    await flushPromises()

    expect(wrapper.get('.dt-module-status__message').text()).toBe(
      'power：归档服务超时',
    )
  })
})

/** 验证自管状态展示模块的浮层与逐槽元信息策略。 */
describe('自己交代状态的模块', () => {
  /** 验证自管模块数据报错时不覆盖整格内容。 */
  it('取不到时不盖整格——十个指标坏一个不该让另外九个一起看不见', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'owns-status', bindings: [POWER_BINDING] }],
      () => ({ state: 'error', message: '快照读不到' }),
    )
    await flushPromises()

    expect(wrapper.find('.dt-module-status').exists()).toBe(false)
    expect(wrapper.find('.owns').exists()).toBe(true)
  })

  /** 验证自管模块等待首帧时不显示加载遮罩浮层。 */
  it('等首帧时也不盖，模块自己画「等待首帧」', async () => {
    const wrapper = mountCells([
      { moduleType: 'owns-status', bindings: [POWER_BINDING] },
    ])
    await flushPromises()

    expect(wrapper.find('.dt-module-status').exists()).toBe(false)
  })

  /** 验证自管模块缺失必绑来源时仍显示未绑定浮层。 */
  it('必绑槽一条都没配时照盖：那时模块连布局都摆不出来', async () => {
    const wrapper = mountCells([{ moduleType: 'owns-strict' }])
    await flushPromises()

    expect(wrapper.get('.dt-module-status--cover').text()).toContain(
      '未绑定数据来源',
    )
  })

  /** 验证逐槽状态结论仅下发给自管状态模块。 */
  it('逐槽结论只下发给自报的模块，其余模块的 meta 里没有这一项', async () => {
    const wrapper = mountCells(
      [
        { moduleType: 'owns-status', bindings: [POWER_BINDING] },
        { moduleType: 'simple', bindings: [POWER_BINDING] },
      ],
      () => ({ state: 'error', message: '快照读不到' }),
    )
    await flushPromises()

    expect(wrapper.get('.owns').attributes('data-meta')).toContain(
      '"slots":{"power":{"state":"error","message":"快照读不到"}}',
    )
    expect(wrapper.get('.seen').attributes('data-meta')).not.toContain('slots')
  })
})

/** 验证连接中断与陈旧数据场景下的角标提示行为。 */
describe('通道断了：数据可能过期', () => {
  /** 验证重连期间保留原有数值并仅显示过期角标。 */
  it('不盖整格——旧值照常显示，只在右上角挂一枚角标', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      'reconnecting',
    )
    await flushPromises()

    expect(wrapper.get('.dt-module-status--badge').text()).toBe('数据可能过期')
    expect(wrapper.find('.dt-module-status--cover').exists()).toBe(false)
    expect(wrapper.get('.seen').attributes('data-values')).toBe('{"power":42}')
  })

  /** 验证陈旧角标渲染在模块内容节点之外。 */
  it('角标不在模块自己的节点里，也就挡不住模块的内容', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      'closed',
    )
    await flushPromises()

    expect(wrapper.get('.seen').find('.dt-module-status--badge').exists()).toBe(
      false,
    )
    expect(wrapper.find('.dt-module-status__veil').exists()).toBe(true)
  })

  /** 验证连接正常时不显示过期角标。 */
  it('通道连着时一枚角标都没有', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      'open',
    )
    await flushPromises()

    expect(wrapper.find('.dt-module-status').exists()).toBe(false)
  })

  /** 验证连接状态转为重连后即时出现过期角标。 */
  it('连着的时候断掉，屏上的旧值当场被标成可能过期', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      'open',
    )
    await flushPromises()
    expect(wrapper.find('.dt-module-status--badge').exists()).toBe(false)

    channelState.value = 'reconnecting'
    await nextTick()

    expect(wrapper.find('.dt-module-status--badge').exists()).toBe(true)
  })

  /** 验证未注入连接状态的宿主环境不显示过期角标。 */
  it('⚠ 设计态与独立渲染不装连接态，于是永远不冒这枚角标', async () => {
    const wrapper = mountCells(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      OK_READER,
    )
    await flushPromises()

    expect(wrapper.find('.dt-module-status').exists()).toBe(false)
  })

  /** 验证连接状态透传至模块元信息对象中。 */
  it('连接态照实透传进 meta，模块要自己画也拿得到', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      'reconnecting',
    )
    await flushPromises()

    expect(wrapper.get('.seen').attributes('data-meta')).toContain(
      '"connectionState":"reconnecting"',
    )
  })

  /** 验证无任何有效数值时仍展示加载态而非过期角标。 */
  it('一个值都没有时说的还是加载中——空格不许被说成有数据', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'simple', bindings: [POWER_BINDING] }],
      'closed',
      PENDING_READER,
    )
    await flushPromises()

    expect(wrapper.get('.dt-module-status--cover').text()).toContain('加载中')
    expect(wrapper.find('.dt-module-status--badge').exists()).toBe(false)
  })

  /** 验证断连时自管状态模块同样显示过期角标。 */
  it('自报交代状态的模块也挂角标：通道断了是整条链路的事', async () => {
    const wrapper = mountWired(
      [{ moduleType: 'owns-status', bindings: [POWER_BINDING] }],
      'closed',
    )
    await flushPromises()

    expect(wrapper.get('.dt-module-status--badge').text()).toBe('数据可能过期')
    expect(wrapper.find('.owns').exists()).toBe(true)
  })

  /** 验证自管模块存在可见陈旧值或断连时仍展示陈旧角标。 */
  it('自报模块在兄弟槽 error/pending 时，只要有可见陈旧读数或断连仍显示陈旧角标', async () => {
    const siblingBinding = fakeBinding({
      id: 'b2',
      fieldKey: 'temp',
      sourceKind: 'opcua',
    })
    /**
     * 返回陈旧功率值及报错温度槽的读取器。
     * @param binding 待读取的绑定信息
     */
    const staleSiblingReader: BindingValueReader = (binding) =>
      binding.fieldKey === 'power'
        ? { state: 'ok', value: 42, timestampMs: 1700, isStale: true }
        : { state: 'error', message: '读取失败' }

    const wrapper = mountWired(
      [
        {
          moduleType: 'owns-status',
          bindings: [POWER_BINDING, siblingBinding],
        },
      ],
      'open',
      staleSiblingReader,
    )
    await flushPromises()

    expect(wrapper.get('.dt-module-status--badge').text()).toBe('数据可能过期')
    expect(wrapper.find('.dt-module-status--cover').exists()).toBe(false)
    expect(wrapper.find('.owns').exists()).toBe(true)

    /**
     * 返回正常功率值及等待温度槽的读取器。
     * @param binding 待读取的绑定信息
     */
    const downPendingReader: BindingValueReader = (binding) =>
      binding.fieldKey === 'power'
        ? { state: 'ok', value: 42, timestampMs: 1700 }
        : { state: 'pending' }

    const downWrapper = mountWired(
      [
        {
          moduleType: 'owns-status',
          bindings: [POWER_BINDING, siblingBinding],
        },
      ],
      'reconnecting',
      downPendingReader,
    )
    await flushPromises()

    expect(downWrapper.get('.dt-module-status--badge').text()).toBe(
      '数据可能过期',
    )
    expect(downWrapper.find('.dt-module-status--cover').exists()).toBe(false)
    expect(downWrapper.find('.owns').exists()).toBe(true)
  })
})

/** 验证未知类型、渲染异常与异步加载失败的隔离及恢复行为。 */
describe('三条失败边界', () => {
  /** 验证未知模块类型显示包含类型名的占位提示。 */
  it('清单里没有这个类型就是一格占位，并把类型名摆出来', async () => {
    const wrapper = mountCells([{ moduleType: 'vendor-gauge' }])
    await flushPromises()

    expect(wrapper.get('.dt-module-fallback').text()).toContain('未知模块类型')
    expect(wrapper.get('.dt-module-fallback').text()).toContain('vendor-gauge')
  })

  /** 验证单个模块渲染抛错仅回退该格且不影响相邻模块。 */
  it('模块渲染抛错时只换掉这一格，隔壁那格照常渲染', async () => {
    const wrapper = mountCells([
      { moduleType: 'boom' },
      { moduleType: 'simple' },
    ])
    await flushPromises()

    expect(wrapper.findAll('.dt-module-fallback')).toHaveLength(1)
    expect(wrapper.get('.dt-module-fallback').text()).toContain('模块渲染失败')
    expect(wrapper.find('.seen').exists()).toBe(true)
  })

  /** 验证空消息异常仅展示占位标题而不渲染详情行。 */
  it('异常没带消息时占位只说标题，不留一行空白', async () => {
    const wrapper = mountCells([{ moduleType: 'silent-boom' }])
    await flushPromises()

    expect(wrapper.get('.dt-module-fallback').text()).toBe('模块渲染失败')
    expect(wrapper.find('.dt-module-fallback__detail').exists()).toBe(false)
  })

  /** 验证修复配置后渲染失败占位可自动恢复。 */
  it('配置改对之后渲染失败自己解除，不必等重挂', async () => {
    const wrapper = mountCells([{ moduleType: 'picky', config: { bad: true } }])
    await flushPromises()
    expect(wrapper.get('.dt-module-fallback').text()).toContain('模块渲染失败')

    await wrapper.setProps({
      cells: [{ moduleType: 'picky', config: { bad: false } }],
    })
    await flushPromises()

    expect(wrapper.find('.picky').exists()).toBe(true)
    expect(wrapper.find('.dt-module-fallback').exists()).toBe(false)
  })

  /** 验证更新为仍抛错的配置时继续保持失败占位。 */
  it('换成仍然会抛的配置时照旧占位，不会来回重试', async () => {
    const wrapper = mountCells([{ moduleType: 'picky', config: { bad: true } }])
    await flushPromises()

    await wrapper.setProps({
      cells: [{ moduleType: 'picky', config: { bad: true, note: '改了别的' } }],
    })
    await flushPromises()

    expect(wrapper.get('.dt-module-fallback').text()).toContain('模块渲染失败')
    expect(wrapper.find('.picky').exists()).toBe(false)
  })

  /** 验证异步模块加载失败重试一次后仍失败则显示占位。 */
  it('异步 chunk 加载失败先重试一次，仍失败才换成占位', async () => {
    chunkAttempts = 0
    const wrapper = mountCells([{ moduleType: 'broken-chunk' }])
    await flushPromises()
    await flushPromises()

    expect(chunkAttempts).toBe(2)
    expect(wrapper.get('.dt-module-fallback').text()).toContain('模块加载失败')
  })

  /** 验证切换模块类型后旧加载的迟到失败不覆盖新模块。 */
  it('快速切换模块类型后，旧异步加载的迟到失败不会把新模块覆盖成加载失败', async () => {
    const rejections: Array<(reason?: unknown) => void> = []
    let attempts = 0
    const slowBroken = fakeManifest({
      type: 'slow-broken',
      component: () => {
        attempts += 1
        return new Promise((_resolve, reject) => {
          rejections.push(reject)
        })
      },
    })
    const localCatalog = fakeCatalog([slowBroken, simple])
    const wrapper = mount(ModuleRenderer, {
      props: {
        moduleType: 'slow-broken',
        nodeId: 'node-1',
        getManifest: localCatalog,
      },
    })

    rejections.shift()?.(new Error('首次超时'))
    await flushPromises()
    expect(attempts).toBe(2)

    await wrapper.setProps({ moduleType: 'simple' })
    await flushPromises()
    expect(wrapper.find('.seen').exists()).toBe(true)

    rejections.shift()?.(new Error('重试仍失败'))
    await flushPromises()

    expect(wrapper.find('.seen').exists()).toBe(true)
    expect(wrapper.find('.dt-module-fallback').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证切换节点标识后旧节点的迟到加载失败不影响新节点。 */
  it('切换节点 id 后，旧节点的异步加载迟到失败不会污染新节点也不再重试', async () => {
    const rejections: Array<(reason?: unknown) => void> = []
    let attempts = 0
    const slowNode = fakeManifest({
      type: 'slow-node',
      component: () => {
        attempts += 1
        if (attempts === 1) {
          return new Promise((_resolve, reject) => {
            rejections.push(reject)
          })
        }
        return asAsyncModule(fakeModuleComponent({ mark: 'seen' }))
      },
    })
    const localCatalog = fakeCatalog([slowNode])
    const wrapper = mount(ModuleRenderer, {
      props: {
        moduleType: 'slow-node',
        nodeId: 'node-1',
        getManifest: localCatalog,
      },
    })

    await wrapper.setProps({ nodeId: 'node-2' })
    await flushPromises()
    expect(wrapper.find('.seen').exists()).toBe(true)

    rejections.shift()?.(new Error('旧节点迟到失败'))
    await flushPromises()

    expect(attempts).toBe(2)
    expect(wrapper.find('.seen').exists()).toBe(true)
    expect(wrapper.find('.dt-module-fallback').exists()).toBe(false)
    wrapper.unmount()
  })

  /** 验证组件卸载后在途异步加载失败不再触发重试。 */
  it('组件卸载后，在途异步加载失败不会继续触发重试', async () => {
    let rejectPending: ((reason?: unknown) => void) | undefined
    let attempts = 0
    const slowBroken = fakeManifest({
      type: 'slow-unmount',
      component: () => {
        attempts += 1
        return new Promise((_resolve, reject) => {
          rejectPending = reject
        })
      },
    })
    const wrapper = mount(ModuleRenderer, {
      props: {
        moduleType: 'slow-unmount',
        nodeId: 'node-1',
        getManifest: fakeCatalog([slowBroken]),
      },
    })

    wrapper.unmount()
    rejectPending?.(new Error('卸载后失败'))
    await flushPromises()

    expect(attempts).toBe(1)
  })
})

/** 验证默认导出对象与模块命名空间对象均可正常渲染。 */
describe('清单交出来的两种模块形状', () => {
  /** 验证普通默认导出对象可以正常渲染。 */
  it('纯对象 `{ default: C }` 渲染得出来', async () => {
    const wrapper = mountCells([{ moduleType: 'simple' }])
    await flushPromises()

    expect(wrapper.find('.seen').exists()).toBe(true)
    expect(wrapper.find('.dt-module-fallback').exists()).toBe(false)
  })

  /** 验证带模块标记的命名空间对象可以正常渲染。 */
  it('带模块标记的命名空间对象也渲染得出来', async () => {
    const wrapper = mountCells([{ moduleType: 'namespaced' }])
    await flushPromises()

    expect(wrapper.find('.namespaced').exists()).toBe(true)
    expect(wrapper.find('.dt-module-fallback').exists()).toBe(false)
  })
})
