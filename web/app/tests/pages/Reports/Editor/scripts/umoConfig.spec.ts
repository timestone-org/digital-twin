/**
 * @fileoverview Umo 报告编辑器安全配置与标题转义测试。
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  UMO_DISABLED_EXTENSIONS,
  escapeUmoDocumentTitle,
} from '@/pages/Reports/Editor/scripts/umoConfig'

/** Umo 报告编辑器安全配置测试集。 */
describe('Umo 报告编辑器安全配置', () => {
  /** 验证禁用打印与导出 PDF 扩展。 */
  it('禁用 print 与 export-pdf 扩展', () => {
    expect(UMO_DISABLED_EXTENSIONS).toContain('print')
    expect(UMO_DISABLED_EXTENSIONS).toContain('export-pdf')
  })

  /** 验证文档标题转义保留正常文案并转义特殊 HTML 字符。 */
  it('对传给 Umo document.title 的模板标题做 HTML 转义，保留正常文案', () => {
    const payload = '月报</title><script>parent.__xss=1</script>'
    const escaped = escapeUmoDocumentTitle(payload)
    expect(escaped).not.toContain('<')
    expect(escaped).not.toContain('>')
    expect(escaped).toBe(
      '月报&lt;/title&gt;&lt;script&gt;parent.__xss=1&lt;/script&gt;',
    )
    expect(escapeUmoDocumentTitle('2026年Q1能效月报 & "汇总" \'v1\'')).toBe(
      '2026年Q1能效月报 &amp; &quot;汇总&quot; &#39;v1&#39;',
    )
    expect(escapeUmoDocumentTitle('正常模板名称')).toBe('正常模板名称')
  })

  /** 验证编辑器组件在传递文档标题时执行转义。 */
  it('ReportEditor.vue 通过 escapeUmoDocumentTitle 传递 document.title', () => {
    const file = join(
      process.cwd(),
      'app',
      'src',
      'pages',
      'Reports',
      'Editor',
      'components',
      'ReportEditor.vue',
    )
    const source = readFileSync(file, 'utf8')
    expect(source).toContain('title: escapeUmoDocumentTitle(props.title)')
  })
})
