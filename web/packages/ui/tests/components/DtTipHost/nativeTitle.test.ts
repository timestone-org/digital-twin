/** @fileoverview 验证原生 title 接管工具函数的命中定位、祖先查找与暂存恢复契约。 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  anchorOf,
  holdTitle,
  pointOf,
  releaseTitle,
} from '../../../src/components/DtTipHost/nativeTitle'

/**
 * 在目标元素上创建并派发指针悬停事件。
 * @param target 派发事件的目标元素。
 */
function pointerAt(target: Element): MouseEvent {
  const event = new MouseEvent('pointerover', { bubbles: true })
  target.dispatchEvent(event)
  return event
}

afterEach(() => {
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

/** 校验指针与焦点事件目标解析逻辑。 */
describe('pointOf', () => {
  /** 验证命中节点位于事件目标内部时优先返回命中节点。 */
  it('命中点落在 target 内部时以命中点为准：禁用控件只能这么找到', () => {
    const bar = document.createElement('div')
    const disabled = document.createElement('button')
    disabled.disabled = true
    bar.append(disabled)
    document.body.append(bar)
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(disabled)

    expect(pointOf(pointerAt(bar))).toBe(disabled)
  })

  /** 验证命中节点位于事件目标外部时回退为事件目标。 */
  it('⚠ 命中点跑到 target 之外说明这次测不准，宁可用 target', () => {
    const here = document.createElement('div')
    const elsewhere = document.createElement('div')
    document.body.append(here, elsewhere)
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(elsewhere)

    expect(pointOf(pointerAt(here))).toBe(here)
  })

  /** 验证无法命中节点时回退为事件目标。 */
  it('没有命中测试的环境退回 target', () => {
    const el = document.createElement('div')
    document.body.append(el)
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(null)

    expect(pointOf(pointerAt(el))).toBe(el)
  })

  /** 验证焦点事件直接返回事件目标。 */
  it('焦点事件没有坐标，一律按 target 算', () => {
    const el = document.createElement('button')
    document.body.append(el)
    const event = new FocusEvent('focusin', { bubbles: true })
    el.dispatchEvent(event)

    expect(pointOf(event)).toBe(el)
  })
})

/** 校验带 title 属性锚点元素的祖先查找逻辑。 */
describe('anchorOf', () => {
  /** 验证返回祖先链上首个具有 title 的元素。 */
  it('沿祖先链找出第一只带 title 的', () => {
    const outer = document.createElement('div')
    outer.setAttribute('title', '说明')
    const inner = document.createElement('span')
    outer.append(inner)

    expect(anchorOf(inner, null)).toBe(outer)
  })

  /** 验证查找时跳过不作为悬停提示的 iframe 元素。 */
  it('⚠ 跳过 iframe / svg 继续往上找：它们的 title 不是悬停提示', () => {
    const outer = document.createElement('div')
    outer.setAttribute('title', '说明')
    const frame = document.createElement('iframe')
    frame.setAttribute('title', '嵌入的页面')
    outer.append(frame)

    expect(anchorOf(frame, null)).toBe(outer)
  })

  /** 验证指针仍在已接管元素内时优先返回当前接管元素。 */
  it('⚠ 指针还在已接管的那只身上就认它：它的 title 已被摘走，重找必然找到别人', () => {
    const held = document.createElement('div')
    const inner = document.createElement('span')
    held.append(inner)
    const outer = document.createElement('div')
    outer.setAttribute('title', '外层')
    outer.append(held)

    expect(anchorOf(inner, held)).toBe(held)
  })

  /** 验证祖先链均无 title 时返回空值。 */
  it('一路上去都没有就是没有', () => {
    const el = document.createElement('div')

    expect(anchorOf(el, null)).toBeNull()
  })
})

/** 校验 title 属性暂存与恢复逻辑。 */
describe('holdTitle / releaseTitle', () => {
  /** 验证暂存并释放后完整恢复原有 title 属性。 */
  it('摘下来再装回去，元素回到一模一样的样子', () => {
    const el = document.createElement('button')
    el.setAttribute('title', '导出这一张')
    document.body.append(el)

    const held = holdTitle(el)
    expect(el.hasAttribute('title')).toBe(false)

    releaseTitle(held)
    expect(el.getAttribute('title')).toBe('导出这一张')
  })

  /** 验证空白 title 属性不执行接管。 */
  it('空白的 title 不值得接管', () => {
    const el = document.createElement('button')
    el.setAttribute('title', '  ')

    expect(holdTitle(el)).toBeNull()
  })

  /** 验证暂存期间若外部写入新 title 则保留新值。 */
  it('⚠ 期间被重新写上了就以新的为准，别拿手上那份旧的盖掉', () => {
    const el = document.createElement('button')
    el.setAttribute('title', '旧的')
    document.body.append(el)

    const held = holdTitle(el)
    el.setAttribute('title', '新的')
    releaseTitle(held)

    expect(el.getAttribute('title')).toBe('新的')
  })

  /** 验证元素脱离文档后释放时不回写 title。 */
  it('元素已经离开文档就作罢，装回去只会把它留在内存里', () => {
    const el = document.createElement('button')
    el.setAttribute('title', '说明')
    document.body.append(el)
    const held = holdTitle(el)
    el.remove()

    releaseTitle(held)

    expect(el.hasAttribute('title')).toBe(false)
  })
})
