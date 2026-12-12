/** @fileoverview happy-dom 缺少 KaTeX 在模块加载时检查的标准文档模式。 */
if (document.compatMode === undefined) {
  Object.defineProperty(document, 'compatMode', {
    value: 'CSS1Compat',
    configurable: true,
  })
}
