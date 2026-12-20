/**
 * @fileoverview 大屏启动装配测试，覆盖模块与控件注册、素材地址解析、数据源注入及刷新节拍。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mount } from '@vue/test-utils'
import { defineComponent, h, ref } from 'vue'
import type { BindingView, DashboardNodeView } from '@dt/contracts'
import {
  __resetModules,
  __resetConfigControls,
  listModules,
  missingConfigControls,
} from '@dt/modules'
import { __resetProviders, getProvider, listProviders } from '@dt/datasources'
import { useRuntimeData, type RuntimeDataSource } from '@dt/runtime'
import { __resetTwin2dAssets, twin2dIconUrl, twin2dImageUrl } from '@dt/twin2d'

import {
  __resetDashboardBootstrap,
  installDashboardDataSources,
  installDashboardModules,
  installDashboardSeries,
  useSeriesEpoch,
  type DashboardSeriesPorts,
} from '@/bootstrap/dashboard'
import { useDashboardValues } from '@/composables/useDashboardValues'

beforeEach(() => {
  __resetModules()
  __resetConfigControls()
  __resetProviders()
  __resetTwin2dAssets()
  __resetDashboardBootstrap()
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 内置模块与配置控件装配测试。 */
describe('模块与控件', () => {
  /** 验证启动装配注册内置模块并补齐全部配置控件。 */
  it('注册内置模块并铺满配置控件', () => {
    installDashboardModules()

    expect(listModules().length).toBeGreaterThan(0)
    expect([...missingConfigControls()]).toEqual([])
  })

  /** 验证重复执行模块装配保持幂等。 */
  it('重复调用只做第一次', () => {
    installDashboardModules()
    const first = listModules().length
    installDashboardModules()

    expect(listModules()).toHaveLength(first)
  })
})

/** 二维孪生素材引用地址解析测试。 */
describe('素材引用接到取回地址上', () => {
  const REF = 'asset:0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8'

  /** 验证图标引用解析为图标资源前缀。 */
  it('2D 孪生的图标引用拼的是图标前缀', () => {
    installDashboardModules()

    expect(twin2dIconUrl(REF)).toBe(
      '/oss/icons/0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8',
    )
  })

  /** 验证底图引用解析为图片资源前缀。 */
  it('2D 孪生的底图引用拼的是图片前缀', () => {
    installDashboardModules()

    expect(twin2dImageUrl(REF)).toBe(
      '/oss/images/0f9a2b3c-4d5e-4f70-8192-a3b4c5d6e7f8',
    )
  })

  /** 验证图标与底图解析结果使用不同前缀。 */
  it('两条不是同一个前缀', () => {
    installDashboardModules()

    expect(twin2dIconUrl(REF)).not.toBe(twin2dImageUrl(REF))
  })

  /** 验证未执行装配前两类素材引用均返回空字符串。 */
  it('没装之前两条都回空串', () => {
    expect(twin2dIconUrl(REF)).toBe('')
    expect(twin2dImageUrl(REF)).toBe('')
  })
})

/** 数据源 provider 装配测试。 */
describe('取数 provider', () => {
  const subscribe = vi.fn(() => () => undefined)

  /** 验证装配后至少包含实时、静态与派生三种数据源。 */
  it('四种来源里至少装上实时 / 常量 / 派生三种', () => {
    installDashboardDataSources({ subscribe })

    expect(
      listProviders()
        .map((provider) => provider.kind)
        .sort(),
    ).toEqual(['computed', 'opcua', 'static'])
  })

  /** 验证实时数据源使用外部注入的订阅函数。 */
  it('实时 provider 用的是注入进来的订阅函数', () => {
    installDashboardDataSources({ subscribe })

    getProvider('opcua').subscribe(['s:1'], () => undefined)

    expect(subscribe).toHaveBeenCalledWith(['s:1'], expect.any(Function))
  })

  /** 验证提供历史取数函数时注册历史数据源。 */
  it('注入了历史取数才装历史 provider', () => {
    installDashboardDataSources({
      subscribe,
      fetchHistory: () =>
        Promise.resolve({ points: [], isTruncated: false, isStale: false }),
    })

    expect(listProviders().map((provider) => provider.kind)).toContain(
      'archive',
    )
  })

  /** 验证未提供历史取数函数时不注册历史数据源。 */
  it('没注入历史取数时不装它——拿实时通道里那几个点冒充历史会画出假曲线', () => {
    installDashboardDataSources({ subscribe })

    expect(listProviders().map((provider) => provider.kind)).not.toContain(
      'archive',
    )
  })

  /** 验证重新装配时替换现有实时订阅函数。 */
  it('重装一次会换掉实时 provider，新屏订的是新主题', () => {
    const older = vi.fn(() => () => undefined)
    const newer = vi.fn(() => () => undefined)
    installDashboardDataSources({ subscribe: older })
    installDashboardDataSources({ subscribe: newer })

    getProvider('opcua').subscribe(['s:1'], () => undefined)

    expect(older).not.toHaveBeenCalled()
    expect(newer).toHaveBeenCalledTimes(1)
  })
})

/** 匿名快照页数据源装配测试。 */
describe('匿名快照页的装配', () => {
  /** 验证未注入订阅函数时跳过实时数据源并保留静态与派生源。 */
  it('不注入订阅时不装实时 provider，常量与派生照常', () => {
    installDashboardDataSources({})

    expect(listProviders()).not.toContain('opcua')
    expect(getProvider('static')).toBeDefined()
    expect(getProvider('computed')).toBeDefined()
  })
})

/** 台账序列数据源装配测试。 */
describe('台账序列的注入', () => {
  /** 验证提供台账取数函数时注册台账数据源。 */
  it('注入了台账取数才装台账 provider', () => {
    installDashboardDataSources({
      fetchDatasetSeries: () =>
        Promise.resolve({ points: [], isTruncated: false, isStale: false }),
    })

    expect(listProviders().map((provider) => provider.kind)).toContain(
      'dataset',
    )
  })

  /** 验证未提供台账取数函数时不注册台账数据源。 */
  it('没注入时不装它', () => {
    installDashboardDataSources({})

    expect(listProviders().map((provider) => provider.kind)).not.toContain(
      'dataset',
    )
  })
})

// 测试用静态绑定对象
const STATIC_BINDING: BindingView = {
  id: 'b-1',
  fieldKey: 'value',
  sourceKind: 'static',
  nodeKey: null,
  staticValueJson: 42,
  computeJson: null,
  detailJson: null,
  transformJson: null,
}

/**
 * 挂载序列取数源宿主并返回子组件读取句柄。
 * @param ports 待注入的序列取数端口
 */
function mountSeries(ports: DashboardSeriesPorts) {
  let source: RuntimeDataSource | null = null
  const child = defineComponent({
    /** 读取运行时注入的数据源实例。 */
    setup() {
      source = useRuntimeData()
      return () => h('span')
    },
  })
  const host = defineComponent({
    /** 装配序列取数端口并渲染子组件。 */
    setup() {
      installDashboardSeries(ports)
      return () => h('div', [h(child)])
    },
  })
  const wrapper = mount(host)
  return { wrapper, read: () => source }
}

/** 序列取数源装配测试。 */
describe('序列取数接进取数源', () => {
  /** 验证装配后提供批量序列读取方法。 */
  it('装上了批量取数口', () => {
    const found = mountSeries({ readPoint: () => undefined })

    expect(found.read()?.readSeries).toBeTypeOf('function')
    found.wrapper.unmount()
  })

  /** 验证覆盖装配后绑定读取器仍读取传入快照。 */
  it('覆盖之后绑定读取器还在，且读的是传进来的快照', () => {
    const found = mountSeries({
      readPoint: () => ({
        state: 'ok',
        value: 7,
        timestampMs: 1,
        quality: 'good',
      }),
    })

    const slot = found.read()?.readBinding()(
      { ...STATIC_BINDING, sourceKind: 'opcua', nodeKey: 's:1' },
      {},
    )

    expect(slot).toEqual({ state: 'ok', value: 7, timestampMs: 1 })
    found.wrapper.unmount()
  })

  /** 验证静态绑定值照常就地计算。 */
  it('常量绑定照常就地算', () => {
    const found = mountSeries({ readPoint: () => undefined })

    expect(found.read()?.readBinding()(STATIC_BINDING, {})).toEqual({
      state: 'ok',
      value: 42,
    })
    found.wrapper.unmount()
  })

  /** 验证连接状态访问器按需挂载。 */
  it('给了连接态就带上，不给就没有这一支', () => {
    const withState = mountSeries({
      readPoint: () => undefined,
      connectionState: () => 'closed',
    })
    const without = mountSeries({ readPoint: () => undefined })

    expect(withState.read()?.connectionState?.()).toBe('closed')
    expect(without.read()?.connectionState).toBeUndefined()
    withState.wrapper.unmount()
    without.wrapper.unmount()
  })

  /** 验证刷新节拍访问器按需挂载。 */
  it('给了节拍就带上，不给就没有这一支', () => {
    const withEpoch = mountSeries({
      readPoint: () => undefined,
      seriesEpoch: () => 3,
    })
    const without = mountSeries({ readPoint: () => undefined })

    expect(withEpoch.read()?.seriesEpoch?.()).toBe(3)
    expect(without.read()?.seriesEpoch).toBeUndefined()
    withEpoch.wrapper.unmount()
    without.wrapper.unmount()
  })
})

// 测试用无绑定节点对象
const BARE_NODE: DashboardNodeView = {
  id: 'n-1',
  parentId: null,
  clientKey: null,
  moduleType: 'header',
  x: 0,
  y: 0,
  w: 10,
  h: 10,
  zIndex: 0,
  isVisible: true,
  configJson: {},
  bindings: [],
}

/**
 * 获取装配后运行时数据源对象暴露的键名列表。
 * @param install 装配取数源的回调函数
 */
function keysOfInstalled(install: () => void): string[] {
  let source: RuntimeDataSource | null = null
  const child = defineComponent({
    /** 读取运行时注入的数据源实例。 */
    setup() {
      source = useRuntimeData()
      return () => h('span')
    },
  })
  const host = defineComponent({
    /** 执行装配回调并渲染子组件。 */
    setup() {
      install()
      return () => h('div', [h(child)])
    },
  })
  const wrapper = mount(host)
  const found = Object.keys(source ?? {}).sort()
  wrapper.unmount()
  return found
}

/** 运行时数据源注入键集一致性测试。 */
describe('两次注入的键集', () => {
  /** 验证序列取数装配包含实时取数装配的全部能力键。 */
  it('序列那一份把实时那一份的每一支都装齐了', () => {
    const nodes = ref<DashboardNodeView[]>([BARE_NODE])
    const realtime = keysOfInstalled(() => {
      useDashboardValues(
        () => nodes.value,
        () => 'd-1',
        { connectionState: () => 'open' },
      )
    })
    const series = keysOfInstalled(() => {
      const values = useDashboardValues(
        () => nodes.value,
        () => 'd-1',
        { connectionState: () => 'open' },
      )
      installDashboardSeries({
        readPoint: values.read,
        connectionState: () => 'open',
        seriesEpoch: () => 0,
      })
    })

    expect(realtime).toEqual(['connectionState', 'readBinding'])
    expect(series).toEqual(
      expect.arrayContaining([...realtime, 'readSeries', 'seriesEpoch']),
    )
  })
})

let pageHidden = false

/** 定义可控制的页面隐藏状态读取属性。 */
function fakeVisibility(): void {
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    get: () => pageHidden,
  })
}

/**
 * 切换页面可见性状态并派发变更事件。
 * @param hidden 目标隐藏状态
 */
function switchVisibility(hidden: boolean): void {
  pageHidden = hidden
  document.dispatchEvent(new Event('visibilitychange'))
}

/** 挂载刷新节拍组合式函数并返回读取句柄。 */
function mountEpoch() {
  let read: (() => number) | null = null
  const host = defineComponent({
    /** 绑定刷新节拍读取器。 */
    setup() {
      read = useSeriesEpoch()
      return () => h('div')
    },
  })
  const wrapper = mount(host)
  return { wrapper, epoch: () => read?.() ?? -1 }
}

/** 序列刷新节拍测试。 */
describe('刷新节拍', () => {
  beforeEach(() => {
    pageHidden = false
    fakeVisibility()
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    Reflect.deleteProperty(document, 'hidden')
  })

  /** 验证刷新节拍按周期递增。 */
  it('每到周期 +1', () => {
    const found = mountEpoch()

    expect(found.epoch()).toBe(0)
    vi.advanceTimersByTime(60_000)
    expect(found.epoch()).toBe(1)
    vi.advanceTimersByTime(60_000)
    expect(found.epoch()).toBe(2)
    found.wrapper.unmount()
  })

  /** 验证页面隐藏期间节拍暂停递增。 */
  it('隐藏之后不再跳', () => {
    const found = mountEpoch()
    switchVisibility(true)

    vi.advanceTimersByTime(600_000)

    expect(found.epoch()).toBe(0)
    found.wrapper.unmount()
  })

  /** 验证页面重新可见时立即递增并恢复周期计数。 */
  it('重新可见时立刻补一拍，并接着按周期走', () => {
    const found = mountEpoch()
    switchVisibility(true)
    vi.advanceTimersByTime(600_000)

    switchVisibility(false)

    expect(found.epoch()).toBe(1)
    vi.advanceTimersByTime(60_000)
    expect(found.epoch()).toBe(2)
    found.wrapper.unmount()
  })

  /** 验证隐藏期间重复触发事件仍保持暂停状态。 */
  it('隐藏期间重复收到事件也只是保持停拍', () => {
    const found = mountEpoch()
    switchVisibility(true)
    switchVisibility(true)

    vi.advanceTimersByTime(600_000)

    expect(found.epoch()).toBe(0)
    found.wrapper.unmount()
  })

  /** 验证可见状态下再次收到可见事件不创建额外定时器。 */
  it('本来就可见时再收到一次事件，只补一拍、不多开定时器', () => {
    const found = mountEpoch()

    switchVisibility(false)

    expect(found.epoch()).toBe(1)
    expect(vi.getTimerCount()).toBe(1)
    found.wrapper.unmount()
  })

  /** 验证挂载时页面已隐藏则不启动定时器。 */
  it('挂上时页面已经是隐藏的，就一开始都不起拍', () => {
    pageHidden = true
    const found = mountEpoch()

    vi.advanceTimersByTime(600_000)

    expect(found.epoch()).toBe(0)
    found.wrapper.unmount()
  })

  /** 验证组件卸载后清理定时器与可见性监听。 */
  it('卸载后定时器与可见性监听都清了', () => {
    const found = mountEpoch()
    vi.advanceTimersByTime(60_000)
    expect(found.epoch()).toBe(1)

    found.wrapper.unmount()
    vi.advanceTimersByTime(600_000)
    switchVisibility(true)
    switchVisibility(false)

    expect(found.epoch()).toBe(1)
    expect(vi.getTimerCount()).toBe(0)
  })
})
