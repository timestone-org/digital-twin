/**
 * @fileoverview 测试辅助工具，用于为 DOM 元素设置固定布局矩形与排版高度。
 */

/**
 * 设置元素的竖向矩形区域与排版高度。
 * @param el 目标元素
 * @param top 顶部坐标
 * @param height 元素高度
 * @param offsetHeight 排版高度，默认与高度一致
 */
export function pin(
  el: Element,
  top: number,
  height: number,
  offsetHeight = height,
): void {
  el.getBoundingClientRect = () => new DOMRect(0, top, 100, height)
  Object.defineProperty(el, 'offsetHeight', {
    configurable: true,
    value: offsetHeight,
  })
}
