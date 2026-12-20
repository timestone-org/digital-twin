/**
 * @fileoverview 原生 title 接管工具，提供提示目标识别、暂存摘除与恢复能力。
 */

const SKIP_TAGS = new Set(['IFRAME', 'SVG']) // 跳过 title 接管的标签集合

/** 已摘除并等待恢复的元素提示记录。 */
export interface HeldTitle {
  el: HTMLElement
  text: string
}

/**
 * 解析事件实际命中的最内层元素。
 * @param event 指针或焦点事件
 */
export function pointOf(event: Event): Element | null {
  const target = event.target instanceof Element ? event.target : null
  if (
    target === null ||
    !(event instanceof MouseEvent) ||
    typeof document.elementFromPoint !== 'function'
  ) {
    return target
  }
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  return hit !== null && hit !== target && target.contains(hit) ? hit : target
}

/**
 * 从命中元素向上查找应展示提示的目标元素。
 * @param from 命中的起始元素
 * @param held 当前已接管的提示元素
 */
export function anchorOf(
  from: Element | null,
  held: HTMLElement | null,
): HTMLElement | null {
  if (from === null) return null
  let node = from.closest<HTMLElement>('[title]')
  while (node !== null) {
    if (!SKIP_TAGS.has(node.tagName.toUpperCase())) {
      if (held !== null && held.contains(node) && node !== held) return node
      break
    }
    node = node.parentElement?.closest<HTMLElement>('[title]') ?? null
  }
  if (held !== null && held.contains(from)) return held
  return node
}

/**
 * 摘除并返回元素的有效提示文本。
 * @param el 目标元素
 */
export function holdTitle(el: HTMLElement): HeldTitle | null {
  const text = el.getAttribute('title') ?? ''
  if (text.trim() === '') return null
  el.removeAttribute('title')
  return { el, text }
}

/**
 * 将暂存的提示文本恢复到仍在文档中的目标元素。
 * @param held 已摘除的提示记录
 */
export function releaseTitle(held: HeldTitle | null): void {
  if (held === null || !held.el.isConnected) return
  if (!held.el.hasAttribute('title')) held.el.setAttribute('title', held.text)
}
