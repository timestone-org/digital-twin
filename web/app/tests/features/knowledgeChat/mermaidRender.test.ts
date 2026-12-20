/** @fileoverview 校验 Mermaid 语法解析、SVG 渲染与安全净化契约。 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mermaidApi = vi.hoisted(() => ({
  initialize: vi.fn(),
  parse: vi.fn(),
  render: vi.fn(),
}))

vi.mock('mermaid', () => ({ default: mermaidApi }))

import {
  readMermaidPalette,
  renderMermaidSvg,
  sanitizeMermaidSvg,
  validateMermaidCode,
} from '@/features/knowledgeChat/mermaidRender'

beforeEach(() => {
  mermaidApi.initialize.mockClear()
  mermaidApi.parse.mockReset()
  mermaidApi.render.mockReset()
})

/** 验证 Mermaid SVG 净化契约。 */
describe('sanitizeMermaidSvg', () => {
  /** 验证危险标签、事件属性与非法协议链接被移除且合法图形得以保留。 */
  it('移除 script、foreignObject、事件属性和危险 href，同时保留合法图形', () => {
    const dirty = [
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)" viewBox="0 0 100 100">',
      '  <script>alert("xss")</script>',
      '  <g onclick="evil()">',
      '    <rect x="0" y="0" width="80" height="40" />',
      '    <text x="10" y="20">2#冷机</text>',
      '    <a href="javascript:alert(1)"><path d="M0 0 L10 10" /></a>',
      '    <image href="javascript:alert(2)" />',
      '    <rect href="javascript:alert(3)" />',
      '    <foreignObject><div>html</div></foreignObject>',
      '  </g>',
      '</svg>',
    ].join('\n')

    const clean = sanitizeMermaidSvg(dirty)
    expect(clean.tagName.toLowerCase()).toBe('svg')
    expect(clean.getAttribute('onload')).toBeNull()
    expect(clean.querySelector('script')).toBeNull()
    expect(clean.querySelector('foreignObject')).toBeNull()
    expect(clean.querySelector('a')).toBeNull()
    const group = clean.querySelector('g')
    expect(group?.getAttribute('onclick')).toBeNull()
    expect(clean.querySelector('rect')).not.toBeNull()
    expect(clean.querySelector('text')?.textContent).toBe('2#冷机')
  })

  /** 验证非 SVG 根节点或无效标记文本被拒绝。 */
  it('拒绝非 SVG 根节点或格式损坏的文档', () => {
    expect(() => sanitizeMermaidSvg('<div>not svg</div>')).toThrow('无效')
  })
})

/** 验证 Mermaid 语法校验、配色读取与 SVG 渲染流程。 */
describe('validateMermaidCode 与 renderMermaidSvg', () => {
  /** 验证源码语法解析返回识别的图表类型并在缺失类型字段时回退默认类型。 */
  it('调用 mermaid.parse 校验语法并返回图表类型', async () => {
    mermaidApi.parse.mockResolvedValueOnce({ diagramType: 'sequence' })
    expect(await validateMermaidCode('sequenceDiagram\nA->>B: hi')).toEqual({
      diagramType: 'sequence',
    })

    mermaidApi.parse.mockResolvedValueOnce(true)
    expect(await validateMermaidCode('flowchart TD\nA-->B')).toEqual({
      diagramType: 'flowchart',
    })
    expect(mermaidApi.initialize).toHaveBeenCalled()
  })

  /** 验证渲染输出经过白名单净化后返回节点与序列化文本。 */
  it('按主题配置渲染并清洗 Mermaid 输出 SVG', async () => {
    const palette = readMermaidPalette(document.body)
    expect(palette).toHaveProperty('text')
    mermaidApi.render.mockResolvedValueOnce({
      svg: '<svg xmlns="http://www.w3.org/2000/svg"><script>bad()</script><rect width="10" height="10" /></svg>',
    })

    const rendered = await renderMermaidSvg(
      'flowchart TD\nA-->B',
      document.body,
    )
    expect(rendered.svgNode.querySelector('script')).toBeNull()
    expect(rendered.svgNode.querySelector('rect')).not.toBeNull()
    expect(rendered.svgMarkup).toContain('<rect')
  })
})
