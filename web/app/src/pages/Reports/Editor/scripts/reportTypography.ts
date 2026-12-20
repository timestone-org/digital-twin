/** @fileoverview 报告段落与标题的缩进属性定义及与编辑器原生缩进的双向同步。 */
import { Extension, type Editor, type EditorEvents } from '@tiptap/core'

// 缩进属性对应的样式与数据属性映射
const STYLES = {
  leftIndentPt: { css: 'margin-left', data: 'data-report-left-indent-pt' },
  rightIndentPt: { css: 'margin-right', data: 'data-report-right-indent-pt' },
  firstLineIndentPt: {
    css: 'text-indent',
    data: 'data-report-first-line-indent-pt',
  },
}
const SYNC_META = 'reportTypographySync' // 原生缩进同步事务标记
/**
 * 校验并返回有限数值，否则返回空。
 * @param value 待校验值
 */
function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}
/**
 * 将带单位的 CSS 长度文本换算为磅值。
 * @param text 长度文本
 */
function cssPoints(text: string): number | null {
  const found = /^(-?\d+(?:\.\d+)?)\s*(pt|px|in|cm|mm|pc)$/u.exec(text.trim())
  if (!found) return null
  const scale: Record<string, number> = {
    pt: 1,
    px: 0.75,
    in: 72,
    cm: 72 / 2.54,
    mm: 72 / 25.4,
    pc: 12,
  }
  return finiteNumber(Number(found[1]) * (scale[found[2] ?? ''] ?? 1))
}
/**
 * 构造单个缩进属性的解析与渲染配置。
 * @param key 缩进属性键名
 */
function indentAttribute(key: keyof typeof STYLES) {
  const style = STYLES[key]
  return {
    default: null,
    parseHTML: (element: HTMLElement): number | null => {
      const raw = element.getAttribute(style.data)
      if (raw !== null && raw.trim()) {
        const exact = finiteNumber(Number(raw))
        if (exact !== null) return exact
      }
      return cssPoints(element.style.getPropertyValue(style.css))
    },
    renderHTML: (attrs: Record<string, unknown>): Record<string, string> => {
      const value = finiteNumber(attrs[key])
      return value === null
        ? {}
        : { [style.data]: String(value), style: `${style.css}: ${value}pt` }
    },
  }
}
/**
 * 判断节点原生缩进属性是否发生变化。
 * @param previous 变更前节点属性
 * @param current 变更后节点属性
 */
function nativeIndentChanged(
  previous: Record<string, unknown>,
  current: Record<string, unknown>,
): boolean {
  return (
    previous['indent'] !== current['indent'] ||
    previous['indentUnit'] !== current['indentUnit']
  )
}
/** 在原生缩进被改动时清除冲突的精确首行缩进属性。 */
function clearChangedFirstLine({
  editor,
  transaction,
}: EditorEvents['transaction']): void {
  if (
    !transaction.docChanged ||
    transaction.getMeta('preventUpdate') !== undefined
  )
    return
  const inverse = transaction.mapping.invert()
  const update = editor.state.tr
  transaction.doc.descendants((node, position) => {
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return
    const exact = finiteNumber(node.attrs['firstLineIndentPt'])
    if (exact === null) return
    const mapped = inverse.mapResult(position + 1)
    if (mapped.deletedAcross || mapped.pos < 1) return
    const previous = transaction.before.nodeAt(mapped.pos - 1)
    if (!previous || previous.type.name !== node.type.name) return
    const previousExact: unknown = previous.attrs['firstLineIndentPt']
    if (
      previousExact !== exact ||
      !nativeIndentChanged(previous.attrs, node.attrs)
    )
      return
    update.setNodeMarkup(position, undefined, {
      ...node.attrs,
      firstLineIndentPt: null,
    })
  })
  if (update.docChanged) editor.view.dispatch(update)
}
/**
 * 将节点的精确首行缩进同步到编辑器原生缩进属性。
 * @param editor 编辑器实例
 */
function synchronizeNativeIndent(editor: Editor): void {
  const update = editor.state.tr
  editor.state.doc.descendants((node, position) => {
    if (node.type.name !== 'paragraph' && node.type.name !== 'heading') return
    const exact = finiteNumber(node.attrs['firstLineIndentPt'])
    if (exact === null || exact < 0) return
    const level = exact / 2
    if (node.attrs['indent'] === level && node.attrs['indentUnit'] === 'pt')
      return
    update.setNodeMarkup(position, undefined, {
      ...node.attrs,
      indent: level,
      indentUnit: 'pt',
    })
  })
  if (update.docChanged) editor.view.dispatch(update.setMeta(SYNC_META, true))
}
/**
 * 处理文档事务以保持精确缩进与原生缩进一致。
 * @param event 事务事件对象
 */
function changed(event: EditorEvents['transaction']): void {
  if (event.transaction.getMeta(SYNC_META) === true) return
  if (event.transaction.getMeta('preventUpdate') !== undefined) {
    synchronizeNativeIndent(event.editor)
    return
  }
  clearChangedFirstLine(event)
}
/** 报告段落与标题缩进扩展。 */
export const reportTypography = Extension.create({
  name: 'reportTypography',
  /** 注册段落与标题的缩进全局属性。 */
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          leftIndentPt: indentAttribute('leftIndentPt'),
          rightIndentPt: indentAttribute('rightIndentPt'),
          firstLineIndentPt: indentAttribute('firstLineIndentPt'),
        },
      },
    ]
  },
  /** 初始化时同步既有节点的原生缩进。 */
  onCreate({ editor }) {
    synchronizeNativeIndent(editor)
  },
  onTransaction: changed,
})
