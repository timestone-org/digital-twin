/**
 * @fileoverview 验证运行态漫游的自动播放、交互中断、闲置续播、跨屏续播与资源清理契约。
 */
import {
  DASHBOARD_ROAM_KEY,
  MAX_ROAM_STEP_MS,
  normalizeTwinConfig,
  type TwinConfig,
} from '@dt/twin-config'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, type PropType } from 'vue'

import { MAX_FRAME_S } from '../src/frameClock'
import { createSceneCore, type SceneCore } from '../src/sceneCore'
import { createHeadlessRenderer } from '../src/testing/createHeadlessRenderer'
import { useRoamTour, type RoamTourController } from '../src/useRoamTour'

const IDLE_MS = 5000 // 测试使用的闲置自动开播等待时长（毫秒）。

/**
 * 构造包含两个视点与漫游配置的归一化孪生配置。
 * @param roamTour 覆盖默认漫游字段的配置项
 */
function twinConfig(roamTour: Record<string, unknown>): TwinConfig {
  return normalizeTwinConfig({
    cameras: [
      { id: 'c1', position: [10, 0, 0], target: [0, 0, 0], fov: 40 },
      { id: 'c2', position: [0, 0, 10], target: [0, 0, 0], fov: 40 },
    ],
    roamTour: { items: ['c1', 'c2'], segmentMs: 1000, ...roamTour },
  })
}

let core: SceneCore
let container: HTMLDivElement
let controller: RoamTourController | null = null

const Host = defineComponent({
  props: {
    config: { type: Object as PropType<TwinConfig>, required: true },
  },
  emits: ['complete'],
  /**
   * 装配运行态漫游控制器并返回空宿主节点。
   * @param props 组件属性
   * @param context 组件上下文
   */
  setup(props, { emit }) {
    controller = useRoamTour({
      core: () => core,
      config: () => props.config,
      span: () => 10,
      onComplete: () => emit('complete'),
    })
    return () => h('div')
  },
})

/**
 * 挂载漫游宿主测试组件。
 * @param config 传递给宿主组件的孪生配置
 */
function mountHost(config: TwinConfig) {
  return mount(Host, { props: { config } })
}

/** 返回当前已挂载的漫游控制器。 */
function roam(): RoamTourController {
  if (controller === null) throw new Error('组合式函数还没挂起来')
  return controller
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  core = createSceneCore({ container, renderer: createHeadlessRenderer() })
  controller = null
})

afterEach(() => {
  container.remove()
  vi.useRealTimers()
})

/** 验证漫游时间线单步上限与渲染帧钟上限保持一致。 */
describe('时间线与帧钟的上限对齐', () => {
  /** 验证漫游单步时长上限等于帧钟单帧上限换算后的毫秒数。 */
  it('单步上限就是帧钟那一帧的上限', () => {
    expect(MAX_ROAM_STEP_MS).toBe(MAX_FRAME_S * 1000)
  })
})

/** 验证漫游在不同启用与自动播放配置下的开播行为。 */
describe('开播时机', () => {
  /** 验证启用并开启自动播放时挂载后立即开播。 */
  it('autoplay 开着时装上就开播', () => {
    const wrapper = mountHost(twinConfig({ enabled: true, autoplay: true }))
    roam().attach()
    expect(roam().playing.value).toBe(true)
    wrapper.unmount()
  })

  /** 验证未开启自动播放时挂载后保持静止。 */
  it('没开 autoplay 就不动镜头', () => {
    const wrapper = mountHost(twinConfig({ enabled: true, autoplay: false }))
    roam().attach()
    expect(roam().playing.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证未启用漫游时即使开启自动播放也不启动。 */
  it('整段没启用时 autoplay 也不开播', () => {
    const wrapper = mountHost(twinConfig({ enabled: false, autoplay: true }))
    roam().attach()
    expect(roam().playing.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证推进时间线时会更新相机位置。 */
  it('推进会把插值出来的位姿落到相机上', () => {
    const wrapper = mountHost(twinConfig({ enabled: true, autoplay: true }))
    roam().attach()
    roam().advance(MAX_ROAM_STEP_MS)
    expect(core.camera.position.x).toBeLessThan(10)
    wrapper.unmount()
  })
})

/** 验证跨屏漫游续播与暂停指令的协作契约。 */
describe('跨屏续播', () => {
  /**
   * 注入跨屏漫游会话桩并挂载宿主组件。
   * @param config 传递给宿主组件的孪生配置
   * @param resume 跨屏会话返回的续播意图
   */
  function mountWithPort(config: TwinConfig, resume: boolean | undefined) {
    const session = {
      consumeResume: vi.fn(() => resume),
      setPlaying: vi.fn<(owner: symbol, value: boolean | null) => void>(),
      complete: vi.fn((_owner: symbol, dispatch: () => void) => dispatch()),
    }
    const wrapper = mount(Host, {
      props: { config },
      global: { provide: { [DASHBOARD_ROAM_KEY]: session } },
    })
    return { wrapper, session }
  }

  /** 验证模型就绪后才消费续播请求，并正确上报自然完播与卸载状态。 */
  it('到模型就绪才续播，并登记自然完播及卸载状态', () => {
    const { wrapper, session } = mountWithPort(
      twinConfig({ enabled: true, loop: false, segmentMs: 100 }),
      true,
    )
    try {
      roam().attach()
      expect(roam().playing.value).toBe(false)
      expect(session.consumeResume).not.toHaveBeenCalled()

      roam().setReady(true)
      roam().setReady(true)
      expect(session.consumeResume).toHaveBeenCalledOnce()
      expect(core.camera.position.toArray()).toEqual([10, 0, 0])
      const owner = session.setPlaying.mock.lastCall?.[0]
      expect(owner).toBeTypeOf('symbol')
      expect(session.setPlaying.mock.calls).toEqual([
        [owner, false],
        [owner, true],
      ])

      roam().advance(100)
      expect(session.setPlaying.mock.lastCall).toEqual([owner, false])
      expect(session.complete).toHaveBeenCalledWith(owner, expect.any(Function))
      expect(wrapper.emitted('complete')).toEqual([[]])
    } finally {
      wrapper.unmount()
    }
    expect(session.setPlaying.mock.lastCall?.[1]).toBeNull()
  })

  /** 验证跨屏暂停状态会覆盖本屏的自动播放和闲置开播设置。 */
  it.each([{ autoplay: true }, { idleAutoplay: true }])(
    '跨屏暂停覆盖本屏的启动设置 %j',
    (startup) => {
      vi.useFakeTimers()
      const { wrapper } = mountWithPort(
        twinConfig({ enabled: true, idleAutoplayDelayMs: IDLE_MS, ...startup }),
        false,
      )
      try {
        roam().attach()
        roam().setReady(true)
        vi.advanceTimersByTime(IDLE_MS)
        expect(roam().playing.value).toBe(false)
      } finally {
        wrapper.unmount()
      }
    },
  )

  /** 验证缺少可播放路线时不会消费跨屏续播请求。 */
  it.each([{ enabled: false }, { enabled: true, items: ['c1'] }])(
    '不具备可播放路线时不领取续播请求 %j',
    (settings) => {
      const { wrapper, session } = mountWithPort(twinConfig(settings), true)
      try {
        roam().attach()
        roam().setReady(true)
        expect(session.consumeResume).not.toHaveBeenCalled()
        expect(roam().playing.value).toBe(false)
      } finally {
        wrapper.unmount()
      }
    },
  )
})

/** 验证用户交互立即停止漫游的行为。 */
describe('用户一碰就停', () => {
  /** 验证轨道控制器开始交互时立即停播。 */
  it('轨道控制器一开始交互就停播', () => {
    const wrapper = mountHost(twinConfig({ enabled: true, autoplay: true }))
    roam().attach()
    core.controls.dispatchEvent({ type: 'start' })
    expect(roam().playing.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证停播后推进时间线不再改变相机位置。 */
  it('停播之后推进不再动镜头', () => {
    const wrapper = mountHost(twinConfig({ enabled: true, autoplay: true }))
    roam().attach()
    core.controls.dispatchEvent({ type: 'start' })
    core.camera.position.set(1, 2, 3)
    roam().advance(MAX_ROAM_STEP_MS)
    expect(core.camera.position.toArray()).toEqual([1, 2, 3])
    wrapper.unmount()
  })
})

/** 验证闲置超时自动开播及交互重置计时的契约。 */
describe('闲置自动开播', () => {
  /** 验证达到闲置等待时长后自动开始播放。 */
  it('闲置到点自己接上', () => {
    vi.useFakeTimers()
    const wrapper = mountHost(
      twinConfig({
        enabled: true,
        autoplay: false,
        idleAutoplay: true,
        idleAutoplayDelayMs: IDLE_MS,
      }),
    )
    roam().attach()
    expect(roam().playing.value).toBe(false)
    vi.advanceTimersByTime(IDLE_MS)
    expect(roam().playing.value).toBe(true)
    wrapper.unmount()
  })

  /** 验证用户交互会重置闲置计时并在新超时后开播。 */
  it('用户一动就重新计时，没到点不会又开播', () => {
    vi.useFakeTimers()
    const wrapper = mountHost(
      twinConfig({
        enabled: true,
        autoplay: true,
        idleAutoplay: true,
        idleAutoplayDelayMs: IDLE_MS,
      }),
    )
    roam().attach()
    core.controls.dispatchEvent({ type: 'start' })
    vi.advanceTimersByTime(IDLE_MS - 1)
    expect(roam().playing.value).toBe(false)
    vi.advanceTimersByTime(1)
    expect(roam().playing.value).toBe(true)
    wrapper.unmount()
  })

  /** 验证手动中断漫游会重置闲置计时器。 */
  it('手动切视点算一次交互，闲置计时从这一下重新算', () => {
    vi.useFakeTimers()
    const wrapper = mountHost(
      twinConfig({
        enabled: true,
        autoplay: false,
        idleAutoplay: true,
        idleAutoplayDelayMs: IDLE_MS,
      }),
    )
    roam().attach()
    vi.advanceTimersByTime(IDLE_MS - 100)
    roam().interrupt()
    vi.advanceTimersByTime(200)
    expect(roam().playing.value).toBe(false)
    vi.advanceTimersByTime(IDLE_MS)
    expect(roam().playing.value).toBe(true)
    wrapper.unmount()
  })

  /** 验证未开启闲置自动播放时不创建计时器。 */
  it('没开闲置自动播时不留计时器', () => {
    vi.useFakeTimers()
    const wrapper = mountHost(
      twinConfig({ enabled: true, idleAutoplay: false }),
    )
    roam().attach()
    expect(vi.getTimerCount()).toBe(0)
    wrapper.unmount()
  })
})

/** 验证漫游控件显隐、手动控制与卸载清理行为。 */
describe('控件与卸载', () => {
  /** 验证启用漫游且存在有效路线时显示控制条。 */
  it('启用且有轨迹时才显示控件', () => {
    const wrapper = mountHost(twinConfig({ enabled: true, showControls: true }))
    expect(roam().showControls.value).toBe(true)
    wrapper.unmount()
  })

  /** 验证视点数量不足两个时隐藏控制条。 */
  it('站点不够两个时不显示控件', () => {
    const wrapper = mountHost(
      twinConfig({ enabled: true, showControls: true, items: ['c1'] }),
    )
    expect(roam().showControls.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证 toggle 可在播放与暂停状态之间切换。 */
  it('toggle 在播与停之间来回', () => {
    const wrapper = mountHost(twinConfig({ enabled: true }))
    roam().attach()
    roam().toggle()
    expect(roam().playing.value).toBe(true)
    roam().toggle()
    expect(roam().playing.value).toBe(false)
    wrapper.unmount()
  })

  /** 验证 next 与 prev 可直接将相机切换至对应站点。 */
  it('下一段与上一段直接把镜头搬到那一站', () => {
    const wrapper = mountHost(twinConfig({ enabled: true }))
    roam().attach()
    roam().next()
    expect(core.camera.position.toArray()).toEqual([0, 0, 10])
    roam().prev()
    expect(core.camera.position.toArray()).toEqual([10, 0, 0])
    wrapper.unmount()
  })

  /** 验证卸载后清理计时器并移除交互监听。 */
  it('卸载后计时器与监听都不再留着', () => {
    vi.useFakeTimers()
    const wrapper = mountHost(
      twinConfig({
        enabled: true,
        idleAutoplay: true,
        idleAutoplayDelayMs: IDLE_MS,
      }),
    )
    roam().attach()
    wrapper.unmount()
    expect(vi.getTimerCount()).toBe(0)
    core.controls.dispatchEvent({ type: 'start' })
    expect(roam().playing.value).toBe(false)
  })
})
