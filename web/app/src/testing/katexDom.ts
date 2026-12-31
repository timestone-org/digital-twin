/** @fileoverview 为测试环境补齐 KaTeX 模块加载所需的标准文档模式。 */
if (document.compatMode === undefined) {
  Object.defineProperty(document, 'compatMode', {
    value: 'CSS1Compat',
    configurable: true,
  })
}
