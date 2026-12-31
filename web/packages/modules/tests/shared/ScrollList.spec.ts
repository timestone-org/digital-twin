/** @fileoverview 验证自动滚动视口组件的滚动判定、减少动态回退、无缝副本、尺寸重测与卸载清理契约。 */
import { mount, type VueWrapper } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { h } from 'vue'

import ScrollList from '../../src/shared/ScrollList.vue'

/** 触发尺寸重新测量的回调占位函数。 */
let remeasure: () => void = () => undefined
let disconnectCount = 0

/** 可手动触发尺寸变化回调的 ResizeObserver 测试桩。 */
class ObserverStub {
  /**
   * 构造尺寸观察器测试桩并记录回调。
   * @param callback 尺寸变化回调
   */
  constructor(callback: () => void) {
    remeasure = callback
  }

  /** 开始观察目标元素。 */
  observe(): void {
    return undefined
  }

  /** 停止观察目标元素。 */
  unobserve(): void {
    return undefined
  }

  /** 断开观察并累计断开次数。 */
  disconnect(): void {
    disconnectCount += 1
  }
}

/**
 * 模拟系统减少动态媒体查询并提供状态切换控制。
 * @param matches 初始减少动态偏好
 */
function stubMotion(matches: boolean) {
  const listeners = new Set<(event: { matches: boolean }) => void>()
  const addEventListener = vi.fn(
    (_type: string, listener: (event: { matches: boolean }) => void) => {
      listeners.add(listener)
    },
  )
  const removeEventListener = vi.fn(
    (_type: string, listener: (event: { matches: boolean }) => void) => {
      listeners.delete(listener)
    },
  )
  vi.stubGlobal('matchMedia', () => ({
    matches,
    addEventListener,
    removeEventListener,
  }))
  return {
    removeEventListener,
    /**
     * 向已注册监听器广播新的减少动态偏好。
     * @param next 新的匹配状态
     */
    change(next: boolean) {
      for (const listener of listeners) listener({ matches: next })
    },
  }
}

/** 模拟可手动推进的动画帧调度器。 */
function stubFrames() {
  const frames = new Map<number, FrameRequestCallback>()
  let nextId = 0
  const cancel = vi.fn((handle: number) => {
    frames.delete(handle)
  })
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    nextId += 1
    frames.set(nextId, callback)
    return nextId
  })
  vi.stubGlobal('cancelAnimationFrame', cancel)
  return {
    cancel,
    pending: () => frames.size,
    /** 执行并清空当前全部待处理动画帧。 */
    flush() {
      const callbacks = [...frames.values()]
      frames.clear()
      for (const callback of callbacks) callback(0)
    },
  }
}

/** 滚动视口测试场景参数。 */
interface Scene {
  contentPx: number
  viewportPx: number
  itemCount?: number
  autoScroll?: boolean
  secondsPerItem?: number
}

/**
 * 按指定场景挂载自动滚动视口并触发一次尺寸测量。
 * @param scene 视口与内容高度场景参数
 */
async function render(scene: Scene) {
  vi.stubGlobal('ResizeObserver', ObserverStub)
  const wrapper = mount(ScrollList, {
    props: {
      itemCount: scene.itemCount ?? 5,
      autoScroll: scene.autoScroll ?? true,
      secondsPerItem: scene.secondsPerItem ?? 3,
    },
    slots: {
      default: ({ isDuplicate }: { isDuplicate?: boolean } = {}) =>
        h(
          'span',
          { class: 'row', tabindex: isDuplicate ? undefined : 0 },
          '一行',
        ),
    },
  })
  Object.defineProperty(
    wrapper.get('.dt-scrolllist__copy').element,
    'scrollHeight',
    {
      configurable: true,
      get: () => scene.contentPx,
    },
  )
  Object.defineProperty(wrapper.get('.dt-scrolllist').element, 'clientHeight', {
    configurable: true,
    get: () => scene.viewportPx,
  })
  remeasure()
  await wrapper.vm.$nextTick()
  return wrapper
}

/**
 * 判断滚动轨道当前是否处于自动滚动状态。
 * @param wrapper 组件包装器
 */
function isRolling(wrapper: VueWrapper): boolean {
  return wrapper
    .get('.dt-scrolllist__track')
    .classes()
    .includes('dt-scrolllist__track--anim')
}

afterEach(() => {
  disconnectCount = 0
  vi.unstubAllGlobals()
})

/** 验证自动滚动启停条件。 */
describe('滚不滚', () => {
  /** 验证内容溢出且开启自动滚动时启动滚动。 */
  it('溢出且开着自动滚动就滚起来', async () => {
    stubMotion(false)
    const wrapper = await render({ contentPx: 300, viewportPx: 200 })

    expect(isRolling(wrapper)).toBe(true)
    expect(wrapper.get('.dt-scrolllist').classes()).not.toContain(
      'dt-scrolllist--static',
    )
    wrapper.unmount()
  })

  /** 验证内容未溢出时退回原生滚动模式。 */
  it('不溢出就退回原生滚动条', async () => {
    stubMotion(false)
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })

    expect(isRolling(wrapper)).toBe(false)
    expect(wrapper.get('.dt-scrolllist').classes()).toContain(
      'dt-scrolllist--static',
    )
    wrapper.unmount()
  })

  /** 验证内容仅超出一个像素时不触发滚动。 */
  it('只差一像素不算溢出', async () => {
    stubMotion(false)
    const wrapper = await render({ contentPx: 201, viewportPx: 200 })

    expect(isRolling(wrapper)).toBe(false)
    wrapper.unmount()
  })

  /** 验证关闭自动滚动时即使溢出也不启动滚动。 */
  it('关了自动滚动就算溢出也不滚', async () => {
    stubMotion(false)
    const wrapper = await render({
      contentPx: 800,
      viewportPx: 200,
      autoScroll: false,
    })

    expect(isRolling(wrapper)).toBe(false)
    wrapper.unmount()
  })

  /** 验证条目数为零时不启动滚动。 */
  it('一个条目都没有时不滚', async () => {
    stubMotion(false)
    const wrapper = await render({
      contentPx: 800,
      viewportPx: 200,
      itemCount: 0,
    })

    expect(isRolling(wrapper)).toBe(false)
    wrapper.unmount()
  })
})

/** 验证减少动态偏好下的滚动行为。 */
describe('减少动态', () => {
  /** 验证挂载时偏好减少动态则直接进入原生滚动模式。 */
  it('挂载时就开着偏好，直接退回原生滚动而不是停在原地', async () => {
    stubMotion(true)
    const wrapper = await render({ contentPx: 800, viewportPx: 200 })

    expect(isRolling(wrapper)).toBe(false)
    expect(wrapper.get('.dt-scrolllist').classes()).toContain(
      'dt-scrolllist--static',
    )
    wrapper.unmount()
  })

  /** 验证运行期开启减少动态偏好时切换为原生滚动模式。 */
  it('运行期改了偏好也跟着退回原生滚动', async () => {
    const motion = stubMotion(false)
    const wrapper = await render({ contentPx: 800, viewportPx: 200 })
    expect(isRolling(wrapper)).toBe(true)

    motion.change(true)
    await wrapper.vm.$nextTick()

    expect(isRolling(wrapper)).toBe(false)
    expect(wrapper.get('.dt-scrolllist').classes()).toContain(
      'dt-scrolllist--static',
    )
    wrapper.unmount()
  })
})

/** 验证滚动状态下的副本渲染与动画样式。 */
describe('滚起来之后', () => {
  /** 验证滚动时渲染隐藏于读屏的无缝副本且不重复聚焦。 */
  it('复制第二份内容做无缝衔接，副本读屏跳过', async () => {
    stubMotion(false)
    const wrapper = await render({ contentPx: 300, viewportPx: 200 })
    const copies = wrapper.findAll('.dt-scrolllist__copy')

    expect(copies).toHaveLength(2)
    expect(copies[1]?.attributes('aria-hidden')).toBe('true')
    expect(copies[1]?.find('.row').exists()).toBe(true)
    expect(copies[0]?.find('.row').attributes('tabindex')).toBe('0')
    expect(copies[1]?.find('.row').attributes('tabindex')).toBeUndefined()
    wrapper.unmount()
  })

  /** 验证未滚动时仅渲染一份内容。 */
  it('不滚时只有一份内容', async () => {
    stubMotion(false)
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })

    expect(wrapper.findAll('.dt-scrolllist__copy')).toHaveLength(1)
    wrapper.unmount()
  })

  /** 验证滚动位移与动画时长按内容高度和条目数计算。 */
  it('位移一份内容的高度，时长按每项秒数算', async () => {
    stubMotion(false)
    const wrapper = await render({
      contentPx: 300,
      viewportPx: 200,
      itemCount: 5,
    })
    const style = wrapper.get('.dt-scrolllist__track').attributes('style') ?? ''

    expect(style).toContain('--dt-scroll-distance: -300px')
    expect(style).toContain('animation-duration: 15s')
    wrapper.unmount()
  })

  /** 验证条目较少时动画时长不低于 4 秒下限。 */
  it('条目少时按下限 4 秒，不至于一闪而过', async () => {
    stubMotion(false)
    const wrapper = await render({
      contentPx: 300,
      viewportPx: 200,
      itemCount: 1,
    })

    expect(wrapper.get('.dt-scrolllist__track').attributes('style')).toContain(
      'animation-duration: 4s',
    )
    wrapper.unmount()
  })

  /** 验证未滚动时不输出动画内联样式。 */
  it('不滚时不写内联样式', async () => {
    stubMotion(false)
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })

    expect(
      wrapper.get('.dt-scrolllist__track').attributes('style'),
    ).toBeUndefined()
    wrapper.unmount()
  })
})

/** 验证条目数变更时的帧调度与重测行为。 */
describe('条目数变化', () => {
  /** 验证条目数变化后延后到下一帧再重新测量。 */
  it('等下一帧再量，这一帧的 DOM 还是上一批', async () => {
    stubMotion(false)
    const frames = stubFrames()
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })

    Object.defineProperty(
      wrapper.get('.dt-scrolllist__copy').element,
      'scrollHeight',
      { configurable: true, get: () => 900 },
    )
    await wrapper.setProps({ itemCount: 20 })
    expect(isRolling(wrapper)).toBe(false)

    frames.flush()
    await wrapper.vm.$nextTick()

    expect(isRolling(wrapper)).toBe(true)
    wrapper.unmount()
  })

  /** 验证连续变更条目数时合并为最后一次待执行测量帧。 */
  it('连着变只保留最后一帧', async () => {
    stubMotion(false)
    const frames = stubFrames()
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })

    await wrapper.setProps({ itemCount: 6 })
    await wrapper.setProps({ itemCount: 7 })

    expect(frames.cancel).toHaveBeenCalledTimes(1)
    expect(frames.pending()).toBe(1)
    wrapper.unmount()
  })
})

/** 验证组件卸载时的资源清理行为。 */
describe('卸载清理', () => {
  /** 验证卸载时断开观察器并移除媒体查询监听。 */
  it('Observer 与偏好监听都摘掉', async () => {
    const motion = stubMotion(false)
    const wrapper = await render({ contentPx: 300, viewportPx: 200 })

    wrapper.unmount()

    expect(disconnectCount).toBe(1)
    expect(motion.removeEventListener).toHaveBeenCalledTimes(1)
  })

  /** 验证卸载时取消尚未执行的测量帧。 */
  it('挂起的量高帧一并取消', async () => {
    stubMotion(false)
    const frames = stubFrames()
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })
    await wrapper.setProps({ itemCount: 9 })

    wrapper.unmount()

    expect(frames.pending()).toBe(0)
  })

  /** 验证无待执行帧时卸载不调用取消方法。 */
  it('没有挂起的帧时不多此一举', async () => {
    stubMotion(false)
    const frames = stubFrames()
    const wrapper = await render({ contentPx: 100, viewportPx: 200 })

    wrapper.unmount()

    expect(frames.cancel).not.toHaveBeenCalled()
  })
})
