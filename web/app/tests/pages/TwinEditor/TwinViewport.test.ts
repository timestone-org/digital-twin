/**
 * @fileoverview 视口组件测试：验证 props 向场景实例同步、回调向事件转换、覆盖层提示及卸载清理。
 */
import type * as ThreeCore from '@dt/three-core'
import type {
  EditorSceneOptions,
  TwinCameraPose,
  TwinSceneSelection,
} from '@dt/three-core'
import { normalizeTwinConfig, type TwinConfig } from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type Mock,
} from 'vitest'

import TwinViewport from '@/pages/TwinEditor/components/TwinViewport.vue'
import type { TwinSelection } from '@/pages/TwinEditor/scripts/types'

/** 视口测试用场景替身接口。 */
interface SceneStub {
  options: EditorSceneOptions
  setConfig: Mock
  setSelection: Mock
  setPickMode: Mock
  setNavigationMode: Mock
  setActive: Mock
  focus: Mock
  snapshot: Mock
  measureDistance: Mock
  dispose: Mock
}

const seam = vi.hoisted<{
  instances: SceneStub[]
  pose: TwinCameraPose
  measured: number
}>(() => ({
  instances: [],
  pose: { position: [1, 2, 3], target: [0, 0, 0], fov: 50 },
  measured: 12.5,
}))

vi.mock('@dt/three-core', async (importOriginal) => {
  const actual = await importOriginal<typeof ThreeCore>()

  /** 用于替代真实三维场景内核的测试替身。 */
  class FakeEditorScene {
    readonly options: EditorSceneOptions
    readonly setConfig = vi.fn()
    readonly setSelection = vi.fn()
    readonly setPickMode = vi.fn()
    readonly setNavigationMode = vi.fn()
    readonly setActive = vi.fn()
    readonly setEffectSimulation = vi.fn()
    readonly focus = vi.fn()
    readonly snapshot = vi.fn(() => seam.pose)
    readonly measureDistance = vi.fn(() => seam.measured)
    readonly dispose = vi.fn()

    /**
     * 记录构造选项并登记替身实例。
     * @param options 场景初始化选项
     */
    constructor(options: EditorSceneOptions) {
      this.options = options
      seam.instances.push(this)
    }
  }
  return { ...actual, EditorScene: FakeEditorScene }
})

/**
 * 构造测试用孪生配置。
 * @param overrides 需要覆盖的配置字段
 */
function twinConfig(overrides: Record<string, unknown> = {}): TwinConfig {
  return normalizeTwinConfig({ model: { asset: '' }, ...overrides })
}

/**
 * 挂载视口组件。
 * @param props 覆盖默认属性的选项
 */
function mountViewport(props: Record<string, unknown> = {}) {
  return mount(TwinViewport, {
    props: {
      config: twinConfig(),
      selection: null,
      pickMode: null,
      navigationMode: 'orbit',
      ...props,
    },
    attachTo: document.body,
  })
}

/** 获取最近创建的场景替身实例。 */
function scene(): SceneStub {
  const instance = seam.instances.at(-1)
  if (instance === undefined) throw new Error('视口没有建起场景')
  return instance
}

beforeEach(() => {
  seam.instances.length = 0
})

afterEach(() => {
  vi.restoreAllMocks()
})

/** 视口与场景实例的接线同步测试。 */
describe('接线', () => {
  /** 验证挂载时将宿主容器与初始状态同步给场景。 */
  it('挂载时把宿主与配置交给场景，并同步初始选中与拾取模式', () => {
    const config = twinConfig()
    const wrapper = mountViewport({
      config,
      selection: { kind: 'anchors', id: 'a1' },
      pickMode: 'node',
    })

    expect(scene().options.config).toStrictEqual(config)
    expect(scene().options.container).toBe(
      wrapper.find('.twin-viewport').element,
    )
    expect(scene().setSelection).toHaveBeenCalledWith({
      kind: 'anchors',
      id: 'a1',
    })
    expect(scene().setPickMode).toHaveBeenCalledWith('node')
    expect(scene().setNavigationMode).toHaveBeenCalledWith('orbit')
    wrapper.unmount()
  })

  /** 验证配置引用变更时通知场景更新。 */
  it('配置换引用时转给场景', async () => {
    const wrapper = mountViewport()
    const next = twinConfig({ anchors: [{ id: 'a1' }] })

    await wrapper.setProps({ config: next })

    expect(scene().setConfig).toHaveBeenCalledWith(next)
    wrapper.unmount()
  })

  /** 验证选中态与拾取模式变更时同步给场景。 */
  it('选中与拾取模式变化时都转给场景', async () => {
    const wrapper = mountViewport()

    await wrapper.setProps({
      selection: { kind: 'model' },
      pickMode: 'position',
    })

    expect(scene().setSelection).toHaveBeenLastCalledWith({ kind: 'model' })
    expect(scene().setPickMode).toHaveBeenLastCalledWith('position')
    wrapper.unmount()
  })

  /** 验证导航模式变化时通知场景并按模式显示提示。 */
  it('编辑操作模式变化时转给场景，游戏档显示操作提示', async () => {
    const wrapper = mountViewport()

    await wrapper.setProps({ navigationMode: 'game' })

    expect(scene().setNavigationMode).toHaveBeenLastCalledWith('game')
    expect(wrapper.get('[data-test="game-navigation-hint"]').text()).toContain(
      'WASD',
    )

    await wrapper.setProps({ navigationMode: 'orbit' })
    expect(wrapper.find('[data-test="game-navigation-hint"]').exists()).toBe(
      false,
    )
    wrapper.unmount()
  })

  /** 验证卸载视口时释放场景资源。 */
  it('卸载时释放场景', () => {
    const wrapper = mountViewport()
    const stub = scene()

    wrapper.unmount()

    expect(stub.dispose).toHaveBeenCalledTimes(1)
  })
})

/** 场景回调转组件事件测试。 */
describe('回调转成事件', () => {
  /** 验证选中回调转换为 select 事件。 */
  it('视口点选转成 select，点空白转成 select null', () => {
    const wrapper = mountViewport()

    scene().options.on.select({ kind: 'anchors', id: 'a1' })
    scene().options.on.select(null)

    expect(wrapper.emitted('select')).toEqual([
      [{ kind: 'anchors', id: 'a1' }],
      [null],
    ])
    wrapper.unmount()
  })

  /** 验证拾取节点、坐标、清单及机位回调均转为对应事件。 */
  it('节点、坐标、节点清单与机位各自转成对应的事件', () => {
    const wrapper = mountViewport()

    scene().options.on.pickNode('pump')
    scene().options.on.pickPosition([1, 2, 3])
    scene().options.on.modelNodes(['pump', 'valve'])
    scene().options.on.marqueeNodes(['pump'])
    scene().options.on.cameraChange(seam.pose)

    expect(wrapper.emitted('pickNode')).toEqual([['pump']])
    expect(wrapper.emitted('pickPosition')).toEqual([[[1, 2, 3]]])
    expect(wrapper.emitted('modelNodes')).toEqual([[['pump', 'valve']]])
    expect(wrapper.emitted('marqueeNodes')).toEqual([[['pump']]])
    expect(wrapper.emitted('cameraChange')).toEqual([[seam.pose]])
    wrapper.unmount()
  })

  /** 验证状态回调转换为 status 事件。 */
  it('状态变化转成 status 事件', () => {
    const wrapper = mountViewport()

    scene().options.on.status('loading', '')
    scene().options.on.status('ready', '')

    expect(wrapper.emitted('status')).toEqual([['loading'], ['ready']])
    wrapper.unmount()
  })
})

/** 视口状态覆盖层与拾取提示测试。 */
describe('覆盖层', () => {
  /** 验证未选择模型时显示空态提示。 */
  it('还没挑模型时说未选择模型', () => {
    const wrapper = mountViewport()

    expect(wrapper.text()).toContain('未选择模型')
    wrapper.unmount()
  })

  /** 验证错误状态时展示原始错误原因。 */
  it('出错时把原因原样显示出来', async () => {
    const wrapper = mountViewport()

    scene().options.on.status('error', '模型地址解析失败')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('模型地址解析失败')
    wrapper.unmount()
  })

  /** 验证加载状态时显示加载提示。 */
  it('装载中显示加载提示', async () => {
    const wrapper = mountViewport()

    scene().options.on.status('loading', '')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).toContain('模型加载中')
    wrapper.unmount()
  })

  /** 验证就绪状态时隐藏占位覆盖层。 */
  it('就绪后覆盖层让位给画面', async () => {
    const wrapper = mountViewport()

    scene().options.on.status('ready', '')
    await wrapper.vm.$nextTick()

    expect(wrapper.text()).not.toContain('未选择模型')
    expect(wrapper.text()).not.toContain('模型加载中')
    wrapper.unmount()
  })

  /** 验证拾取模式显示提示条并在退出后隐藏。 */
  it('拾取模式下给出提示条，回到浏览态就收起', async () => {
    const wrapper = mountViewport({ pickMode: 'position' })

    expect(wrapper.text()).toContain('以获取坐标')

    await wrapper.setProps({ pickMode: null })
    expect(wrapper.text()).not.toContain('以获取坐标')
    wrapper.unmount()
  })

  /** 验证自定义拾取提示文案覆盖默认文案。 */
  it('给了提示文案时顶掉缺省那句', () => {
    const wrapper = mountViewport({
      pickMode: 'position',
      pickHint: '在模型表面点一下，新信息牌会吸附到那个点',
    })

    expect(wrapper.text()).toContain('新信息牌会吸附到那个点')
    expect(wrapper.text()).not.toContain('以获取坐标')
    wrapper.unmount()
  })

  /** 验证点击取消按钮派发 cancelPick 事件。 */
  it('提示条上的取消按钮发 cancelPick', async () => {
    const wrapper = mountViewport({ pickMode: 'position' })

    await wrapper.find('.twin-viewport__pick button').trigger('click')

    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证仅拾取模式下按 Esc 派发 cancelPick 事件。 */
  it('拾取中按 Esc 发 cancelPick，浏览态按了不发', async () => {
    const wrapper = mountViewport({ pickMode: 'position' })

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('cancelPick')).toHaveLength(1)

    await wrapper.setProps({ pickMode: null })
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(wrapper.emitted('cancelPick')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证卸载后按 Esc 不再派发 cancelPick 事件。 */
  it('卸载后按 Esc 不再发事件', () => {
    const wrapper = mountViewport({ pickMode: 'position' })
    wrapper.unmount()

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))

    expect(wrapper.emitted('cancelPick')).toBeUndefined()
  })

  /** 验证 token 背景色以 CSS 变量形式应用。 */
  it('背景配的是 token 时套上 var()', () => {
    const wrapper = mountViewport({
      config: twinConfig({
        model: { asset: '', background: '--surface-base' },
      }),
    })

    expect(wrapper.find('.twin-viewport').attributes('style')).toContain(
      'var(--surface-base)',
    )
    wrapper.unmount()
  })
})

/** 选中类型兼容性测试。 */
describe('选中形状的两份声明', () => {
  /** 验证页面侧与场景侧选中类型可互相赋值。 */
  it('页面侧与视口侧的选中可以互相赋值', () => {
    const fromPage: TwinSelection = { kind: 'anchors', id: 'a1' }
    const toScene: TwinSceneSelection = fromPage
    const back: TwinSelection = toScene

    expect(back).toBe(fromPage)
  })
})

/** 视口对外暴露方法测试。 */
describe('暴露给页面的几个方法', () => {
  /** 验证 focus 方法转发至场景实例。 */
  it('对焦请求转给场景', () => {
    const wrapper = mountViewport()

    wrapper.vm.focus({ kind: 'parts', id: 'part-pump' })

    expect(scene().focus).toHaveBeenCalledWith({
      kind: 'parts',
      id: 'part-pump',
    })
    wrapper.unmount()
  })

  /** 验证 snapshot 方法返回当前机位快照。 */
  it('取当前机位给出场景的快照', () => {
    const wrapper = mountViewport()

    expect(wrapper.vm.snapshot()).toEqual(seam.pose)
    wrapper.unmount()
  })

  /** 验证 measureDistance 方法转发参考系并返回测量结果。 */
  it('测距请求带着参考系转给场景，量出来的数原样交回', () => {
    const wrapper = mountViewport()

    expect(wrapper.vm.measureDistance('part-center')).toBe(seam.measured)
    expect(scene().measureDistance).toHaveBeenCalledWith('part-center')
    wrapper.unmount()
  })

  /** 验证 stageEl 方法返回视口根元素。 */
  it('交出视口宿主元素，助手截图拿它当根', () => {
    const wrapper = mountViewport()

    expect(wrapper.vm.stageEl()).toBe(wrapper.find('.twin-viewport').element)
    wrapper.unmount()
  })
})

/** 目标大屏比例框测试。 */
describe('按大屏格子留边', () => {
  /** 验证可切换铺满与比例框模式且复用同一场景实例。 */
  it('能铺满编辑区并恢复大屏比例，复用已有场景', async () => {
    const wrapper = mountViewport({ targetSize: { width: 1600, height: 900 } })
    const toggle = wrapper.get('.twin-viewport__frame-toggle')
    await toggle.trigger('click')
    expect(wrapper.get('.twin-viewport').classes()).not.toContain(
      'twin-viewport--framed',
    )
    expect(toggle.attributes('aria-pressed')).toBe('true')
    await toggle.trigger('click')
    expect(wrapper.get('.twin-viewport').classes()).toContain(
      'twin-viewport--framed',
    )
    expect(seam.instances).toHaveLength(1)
    wrapper.unmount()
  })
  /** 验证向视口传递目标尺寸比例变量。 */
  it('把大屏格子的宽高交给比例框', () => {
    const wrapper = mountViewport({
      targetSize: { width: 1280, height: 720 },
    })

    const style = wrapper.find('.twin-viewport').attributes('style') ?? ''
    expect(style).toContain('--twin-frame-w: 1280')
    expect(style).toContain('--twin-frame-h: 720')
    wrapper.unmount()
  })

  /** 验证提供目标尺寸时应用比例框类名。 */
  it('挂上比例框的类名', () => {
    const wrapper = mountViewport({
      targetSize: { width: 1280, height: 720 },
    })

    expect(wrapper.find('.twin-viewport').classes()).toContain(
      'twin-viewport--framed',
    )
    wrapper.unmount()
  })

  /** 验证未提供目标尺寸时不锁定比例。 */
  it('没给尺寸时铺满，不凭空锁一个比例', () => {
    const wrapper = mountViewport()

    const viewport = wrapper.find('.twin-viewport')
    expect(viewport.attributes('style') ?? '').not.toContain('--twin-frame')
    expect(viewport.classes()).not.toContain('twin-viewport--framed')
    wrapper.unmount()
  })

  /** 验证非法目标尺寸按未提供处理。 */
  it('尺寸不合法时当没给', () => {
    const wrapper = mountViewport({ targetSize: { width: 0, height: 720 } })

    expect(wrapper.find('.twin-viewport').classes()).not.toContain(
      'twin-viewport--framed',
    )
    wrapper.unmount()
  })
})
