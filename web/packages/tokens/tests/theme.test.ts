/**
 * @fileoverview 验证设计令牌运行时读取、兜底返回值与祖先主题变更监听契约。
 */
import { describe, expect, it, vi } from 'vitest'

import { CONTROL_SIZE_PX, observeThemeChange, readToken } from '../src/theme'

/** 验证控件尺寸像素常量与样式令牌取值一致。 */
describe('CONTROL_SIZE_PX', () => {
  /** 验证三档控件尺寸像素常量等于约定数值。 */
  it('三档与 tokens.scss 的 --ctl-h-* 同值', () => {
    expect(CONTROL_SIZE_PX).toEqual({ sm: 32, md: 40, lg: 48 })
  })
})

/** 验证 CSS 变量读取与兜底回退行为。 */
describe('readToken', () => {
  /** 验证目标变量不存在时返回兜底值。 */
  it('变量缺席时返回兜底值', () => {
    expect(readToken('--nope', 'fallback')).toBe('fallback')
  })

  /** 验证目标变量存在时返回其计算值。 */
  it('读得到时返回计算值', () => {
    document.documentElement.style.setProperty('--probe', '#fff')
    expect(readToken('--probe', 'fallback')).toBe('#fff')
    document.documentElement.style.removeProperty('--probe')
  })

  /** 验证支持从指定宿主元素读取级联变量值。 */
  it('可以指定宿主元素读级联', () => {
    const host = document.createElement('div')
    host.style.setProperty('--probe', 'red')
    document.body.appendChild(host)
    expect(readToken('--probe', 'fallback', host)).toBe('red')
    host.remove()
  })
})

/** 创建父子两级挂载元素并返回清理回调。 */
function mountChain(): {
  stage: HTMLElement
  host: HTMLElement
  remove: () => void
} {
  const stage = document.createElement('div')
  const host = document.createElement('div')
  stage.appendChild(host)
  document.body.appendChild(stage)
  return { stage, host, remove: () => stage.remove() }
}

/** 验证祖先链主题变更侦测与解除监听行为。 */
describe('observeThemeChange', () => {
  /** 验证仅发生位移、缩放或非主题类名变更时不触发主题重绘。 */
  it('平移、缩放和布局类变化不会重绘配色', async () => {
    const { stage, host, remove } = mountChain()
    const onChange = vi.fn()
    const onLayoutChange = vi.fn()
    const stop = observeThemeChange(host, onChange, { onLayoutChange })
    try {
      stage.style.transform = 'translate(20px, 10px) scale(1.1)'
      stage.style.width = '600px'
      stage.classList.add('qa-chart-is-dragging')
      await vi.waitFor(() => expect(onLayoutChange).toHaveBeenCalledTimes(1))
      expect(onChange).not.toHaveBeenCalled()
    } finally {
      stop()
      remove()
    }
  })

  /** 验证祖先节点修改内联主题变量时触发变更回调。 */
  it('祖先改内联变量时回调', async () => {
    const { stage, host, remove } = mountChain()
    const onChange = vi.fn()
    stage.style.setProperty('--accent-primary', 'blue')
    const stop = observeThemeChange(host, onChange, { themeTarget: stage })
    try {
      stage.style.setProperty('--accent-primary', 'red')
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    } finally {
      stop()
      remove()
    }
  })

  /** 验证文档根切换类名并改变生效颜色时触发变更回调。 */
  it('文档根换类并改变生效的颜色时换肤', async () => {
    const { host, remove } = mountChain()
    const onChange = vi.fn()
    const stylesheet = document.createElement('style')
    stylesheet.textContent = ':root.qa-theme-light { color: red; }'
    document.head.append(stylesheet)
    const stop = observeThemeChange(host, onChange)
    try {
      document.documentElement.classList.add('qa-theme-light')
      await vi.waitFor(() => expect(onChange).toHaveBeenCalledTimes(1))
    } finally {
      stop()
      document.documentElement.classList.remove('qa-theme-light')
      stylesheet.remove()
      remove()
    }
  })

  /** 验证仅修改宿主自身变量时不触发主题变更回调。 */
  it('改 host 自己不回调——写变量的是舞台根不是它', async () => {
    const { stage, host, remove } = mountChain()
    const onChange = vi.fn()
    const stop = observeThemeChange(host, onChange, { themeTarget: stage })
    host.style.setProperty('--accent-primary', 'red')
    stage.style.setProperty('--accent-primary', 'blue')
    await vi.waitFor(() => expect(onChange).toHaveBeenCalled())
    expect(onChange).toHaveBeenCalledTimes(1)
    stop()
    remove()
  })

  /** 验证调用解除函数后不再接收后续主题变更回调。 */
  it('取消后不再回调', async () => {
    const { stage, host, remove } = mountChain()
    const stopped = vi.fn()
    const alive = vi.fn()
    observeThemeChange(host, stopped, { themeTarget: stage })()
    const keep = observeThemeChange(host, alive, { themeTarget: stage })

    stage.style.setProperty('--accent-primary', 'red')
    await vi.waitFor(() => expect(alive).toHaveBeenCalled())

    expect(stopped).not.toHaveBeenCalled()
    keep()
    remove()
  })

  /** 验证缺少 MutationObserver 的运行环境返回可安全调用的空解除函数。 */
  it('没有 MutationObserver 的环境返回一个能安全调用的空函数', () => {
    const { host, remove } = mountChain()
    vi.stubGlobal('MutationObserver', undefined)
    const stop = observeThemeChange(host, vi.fn())
    expect(() => stop()).not.toThrow()
    vi.unstubAllGlobals()
    remove()
  })
})
