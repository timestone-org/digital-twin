/**
 * @fileoverview 提供 Mermaid 图表语法校验、主题配色读取与 SVG 清洗渲染能力。
 */
import type MermaidType from 'mermaid'
import { readToken } from '@dt/tokens'

/** Mermaid 运行时模块接口类型。 */
type MermaidApi = typeof MermaidType

// SVG 净化后允许保留的标签白名单
const ALLOWED_SVG_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'style',
  'marker',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
  'desc',
  'clippath',
  'lineargradient',
  'radialgradient',
  'stop',
  'pattern',
])

const BLOCKED_ATTR_PREFIX = 'on' // 禁止保留的事件属性前缀
const UNSAFE_URI_RE = /^\s*(?:javascript|vbscript|data)\s*:/i // 禁止保留的危险链接协议正则

let mermaidLoader: Promise<MermaidApi> | null = null
let renderCounter = 0

/** 按需加载并复用 Mermaid 渲染库实例。 */
async function loadMermaid(): Promise<MermaidApi> {
  if (mermaidLoader === null) {
    mermaidLoader = import('mermaid').then((mod) => mod.default)
  }
  return await mermaidLoader
}

/** Mermaid 图表渲染所需的主题配色集合。 */
export interface MermaidPalette {
  background: string
  surface: string
  surfaceRaised: string
  border: string
  text: string
  accent: string
  line: string
}

/**
 * 读取指定容器当前主题下的 Mermaid 配色变量。
 * @param host 可选的样式上下文宿主元素
 */
export function readMermaidPalette(host?: Element | null): MermaidPalette {
  const el = host ?? document.documentElement
  const fallbackText = getComputedStyle(el).color
  return {
    background: readToken('--surface-panel', fallbackText, el),
    surface: readToken('--surface-raised', fallbackText, el),
    surfaceRaised: readToken('--surface-sunken', fallbackText, el),
    border: readToken('--border-default', fallbackText, el),
    text: readToken('--text-primary', fallbackText, el),
    accent: readToken('--accent-primary', fallbackText, el),
    line: readToken('--text-secondary', fallbackText, el),
  }
}

/**
 * 按给定主题配色初始化 Mermaid 渲染配置。
 * @param api Mermaid 模块实例
 * @param palette 当前主题配色集合
 */
function configureMermaid(api: MermaidApi, palette: MermaidPalette): void {
  api.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: 'base',
    flowchart: { htmlLabels: false, useMaxWidth: true },
    sequence: { useMaxWidth: true },
    themeVariables: {
      background: palette.background,
      primaryColor: palette.surface,
      primaryTextColor: palette.text,
      primaryBorderColor: palette.accent,
      secondaryColor: palette.surfaceRaised,
      tertiaryColor: palette.surfaceRaised,
      lineColor: palette.line,
      textColor: palette.text,
      edgeLabelBackground: palette.background,
      clusterBkg: palette.surfaceRaised,
      clusterBorder: palette.border,
      actorBkg: palette.surface,
      actorBorder: palette.accent,
      actorTextColor: palette.text,
      signalColor: palette.line,
      signalTextColor: palette.text,
    },
  })
}

/**
 * 校验 Mermaid 源码语法并返回识别出的图表类型。
 * @param code 待校验的 Mermaid 源码
 */
export async function validateMermaidCode(
  code: string,
): Promise<{ diagramType: string }> {
  const api = await loadMermaid()
  configureMermaid(api, readMermaidPalette())
  const result = await api.parse(code)
  const diagramType =
    typeof result === 'object' &&
    result !== null &&
    'diagramType' in result &&
    typeof result.diagramType === 'string'
      ? result.diagramType
      : 'flowchart'
  return { diagramType }
}

/**
 * 解析并净化 Mermaid 产出的 SVG 字符串，返回可安全挂载的根节点。
 * @param svgMarkup 原始 SVG 标记文本
 */
export function sanitizeMermaidSvg(svgMarkup: string): SVGSVGElement {
  const parser = new DOMParser()
  const doc = parser.parseFromString(svgMarkup, 'image/svg+xml')
  const parseError = doc.querySelector('parsererror')
  const root = doc.documentElement
  if (parseError !== null || root.tagName.toLowerCase() !== 'svg') {
    throw new Error('流程图 SVG 渲染输出无效')
  }
  pruneNode(root)
  if (!(root instanceof SVGSVGElement)) {
    throw new Error('流程图根节点不是有效的 SVG 元素')
  }
  return root
}

/**
 * 递归移除元素上不允许的标签、事件属性与危险链接。
 * @param element 待净化的当前元素节点
 */
function pruneNode(element: Element): void {
  for (const attr of [...element.attributes]) {
    const name = attr.name.toLowerCase()
    if (name.startsWith(BLOCKED_ATTR_PREFIX)) {
      element.removeAttribute(attr.name)
      continue
    }
    if (
      (name === 'href' || name === 'xlink:href') &&
      UNSAFE_URI_RE.test(attr.value)
    ) {
      element.removeAttribute(attr.name)
    }
  }
  for (const child of [...element.children]) {
    const tag = child.tagName.toLowerCase()
    if (!ALLOWED_SVG_TAGS.has(tag)) {
      child.remove()
      continue
    }
    pruneNode(child)
  }
}

/**
 * 按当前主题将 Mermaid 源码渲染为已净化的 SVG 节点与文本。
 * @param code Mermaid 图表源码
 * @param host 可选的样式上下文宿主元素
 */
export async function renderMermaidSvg(
  code: string,
  host?: Element | null,
): Promise<{ svgNode: SVGSVGElement; svgMarkup: string }> {
  const api = await loadMermaid()
  configureMermaid(api, readMermaidPalette(host))
  renderCounter += 1
  const id = `dt-mermaid-${renderCounter}`
  const rendered = await api.render(id, code)
  const svgNode = sanitizeMermaidSvg(rendered.svg)
  const serializer = new XMLSerializer()
  return {
    svgNode,
    svgMarkup: serializer.serializeToString(svgNode),
  }
}
