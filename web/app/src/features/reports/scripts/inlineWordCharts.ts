/** @fileoverview 在文档预览副本中将原生图表替换为定位标记并提取页眉水印文本，单图表异常时就地降级。 */
import JSZip from 'jszip'
import type { ReportSchemas } from '@dt/contracts'
import {
  CHART_NS,
  parseWordXml,
  readWordChart,
  wordElements,
} from './wordChart'

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main' // Word 正文命名空间
// 文档关系命名空间
const REL_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
// 绘图尺寸命名空间
const EXTENT_NS =
  'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006' // 标记兼容性命名空间
const VML_NS = 'urn:schemas-microsoft-com:vml' // VML 矢量标记命名空间

/** 预览文档中的图表占位信息与解析结果。 */
export interface InlineWordChart {
  marker: string
  node: ReportSchemas['NodeValue'] | null
  error?: string
  widthCm: number
  heightCm: number
}

/** 预处理后的预览文档及其图表与水印信息。 */
export interface ReportPreviewDocument {
  blob: Blob
  charts: InlineWordChart[]
  watermarkText: string
}

/**
 * 读取压缩包内指定路径的 XML 文本并校验体积上限。
 * @param zip 文档压缩包
 * @param path 压缩包内文件路径
 */
async function readXml(zip: JSZip, path: string): Promise<string> {
  const file = zip.file(path)
  if (!file) throw new Error(`报告缺少内部文件：${path}`)
  const xml = await file.async('string')
  if (xml.length > 4_000_000) throw new Error('报告内部文件超出预览范围')
  return xml
}

/**
 * 根据关系 ID 解析并校验内部图表文件路径。
 * @param relations 文档关系 XML
 * @param id 图表关系 ID
 */
function chartPath(relations: XMLDocument, id: string): string {
  const relation = Array.from(relations.documentElement.children).find(
    (item) => item.getAttribute('Id') === id,
  )
  const target = relation?.getAttribute('Target') ?? ''
  if (
    relation?.getAttribute('TargetMode') === 'External' ||
    !/^(?:\/word\/)?charts\/[\w.-]+\.xml$/.test(target)
  )
    throw new Error('报告图表引用无效，请下载原件查看')
  return target.startsWith('/') ? target.slice(1) : `word/${target}`
}

/**
 * 读取绘图尺寸属性并换算为厘米，缺失或异常时返回回退值。
 * @param extent 绘图尺寸元素
 * @param key 尺寸属性名
 * @param fallback 缺省尺寸（厘米）
 */
function dimension(
  extent: Element | undefined,
  key: string,
  fallback: number,
): number {
  const value = Number(extent?.getAttribute(key)) / 360_000
  return Number.isFinite(value) && value > 0 ? Math.min(value, 60) : fallback
}

/**
 * 判断元素是否位于兼容性回退节点内。
 * @param element 待检查元素
 */
function isInsideFallback(element: Element): boolean {
  let cursor: Node | null = element.parentNode
  while (cursor) {
    if (
      cursor.nodeType === Node.ELEMENT_NODE &&
      (cursor as Element).namespaceURI === MC_NS &&
      (cursor as Element).localName === 'Fallback'
    ) {
      return true
    }
    cursor = cursor.parentNode
  }
  return false
}

/**
 * 从文档页眉中提取水印文本，未找到或不可读时返回空串。
 * @param zip 文档压缩包
 */
async function extractHeaderWatermark(zip: JSZip): Promise<string> {
  const headers = Object.keys(zip.files).filter((name) =>
    /^word\/header\d*\.xml$/.test(name),
  )
  for (const name of headers) {
    try {
      const xml = await readXml(zip, name)
      const doc = parseWordXml(xml)
      const paths = wordElements(doc, VML_NS, 'textpath')
      for (const path of paths) {
        const text = (path.getAttribute('string') ?? '').trim()
        if (text) return text
      }
      // eslint-disable-next-line no-empty
    } catch {}
  }
  return ''
}

/**
 * 生成带图表定位标记的预览副本并提取水印与图表数据，不修改下载原件。
 * @param blob 文档原件
 */
export async function prepareInlineWordCharts(
  blob: Blob,
): Promise<ReportPreviewDocument> {
  const zip = await JSZip.loadAsync(new Uint8Array(await blob.arrayBuffer()))
  const watermarkText = await extractHeaderWatermark(zip)
  const xml = await readXml(zip, 'word/document.xml')
  const document = parseWordXml(xml)
  const drawings = wordElements(document, WORD_NS, 'drawing').filter(
    (drawing) =>
      !isInsideFallback(drawing) &&
      wordElements(drawing, CHART_NS, 'chart').length > 0,
  )
  if (!drawings.length) return { blob, charts: [], watermarkText }
  if (drawings.length > 100) throw new Error('报告图表数量超出预览范围')
  const relations = parseWordXml(
    await readXml(zip, 'word/_rels/document.xml.rels'),
  )
  let prefix = 'DT_REPORT_CHART_'
  while (xml.includes(prefix)) prefix += '_'
  const charts: InlineWordChart[] = []
  for (const drawing of drawings) {
    const id =
      wordElements(drawing, CHART_NS, 'chart')[0]?.getAttributeNS(
        REL_NS,
        'id',
      ) ?? ''
    const marker = `${prefix}${charts.length}__`
    const extent = wordElements(drawing, EXTENT_NS, 'extent')[0]
    const widthCm = dimension(extent, 'cx', 14)
    const heightCm = dimension(extent, 'cy', 7.78)
    const targetXml = await readXml(zip, chartPath(relations, id))
    try {
      const node = readWordChart(targetXml)
      charts.push({ marker, node, widthCm, heightCm })
    } catch (caught) {
      charts.push({
        marker,
        node: null,
        error:
          caught instanceof Error
            ? caught.message
            : '该图表暂不支持在线预览，请下载 Word 原件查看',
        widthCm,
        heightCm,
      })
    }
    const text = document.createElementNS(WORD_NS, 'w:t')
    text.textContent = marker
    drawing.replaceWith(text)
  }
  zip.file('word/document.xml', new XMLSerializer().serializeToString(document))
  const bytes = await zip.generateAsync({ type: 'uint8array' })
  return { blob: new Blob([bytes]), charts, watermarkText }
}

/**
 * 创建用于挂载单个图表的占位容器元素。
 * @param chart 图表占位信息
 */
function createTarget(chart: InlineWordChart): HTMLElement {
  const target = document.createElement('span')
  target.dataset.reportChart = chart.marker
  Object.assign(target.style, {
    display: 'inline-block',
    width: `${chart.widthCm}cm`,
    maxWidth: '100%',
    height: `${chart.heightCm}cm`,
    textIndent: '0',
    verticalAlign: 'middle',
  })
  return target
}

/**
 * 将文本节点中的图表定位标记替换为图表挂载容器。
 * @param node 待扫描的文本节点
 * @param pending 尚未定位的图表映射
 * @param anchors 已定位图表挂载点集合
 */
function replaceMarkersInTextNode(
  node: Text,
  pending: Map<string, InlineWordChart>,
  anchors: { chart: InlineWordChart; target: HTMLElement }[],
): void {
  const value = node.textContent ?? ''
  if (!value) return
  const hits: { index: number; chart: InlineWordChart }[] = []
  for (const [marker, chart] of pending) {
    const index = value.indexOf(marker)
    if (index !== -1) hits.push({ index, chart })
  }
  if (!hits.length) return
  hits.sort((left, right) => left.index - right.index)
  const fragment = document.createDocumentFragment()
  let cursor = 0
  for (const { index, chart } of hits) {
    if (index < cursor) continue
    if (index > cursor) {
      fragment.appendChild(document.createTextNode(value.slice(cursor, index)))
    }
    const target = createTarget(chart)
    fragment.appendChild(target)
    anchors.push({ chart, target })
    pending.delete(chart.marker)
    cursor = index + chart.marker.length
  }
  if (cursor < value.length) {
    fragment.appendChild(document.createTextNode(value.slice(cursor)))
  }
  node.parentNode?.replaceChild(fragment, node)
}

/**
 * 在正文节点中定位并替换图表标记，返回各图表的挂载容器。
 * @param host 文档正文容器
 * @param charts 图表占位清单
 */
export function locateWordCharts(host: HTMLElement, charts: InlineWordChart[]) {
  const pending = new Map(charts.map((chart) => [chart.marker, chart]))
  const anchors: { chart: InlineWordChart; target: HTMLElement }[] = []
  const textNodes: Text[] = []
  const walker = document.createTreeWalker(host, NodeFilter.SHOW_TEXT)
  let current = walker.nextNode()
  while (current) {
    if (current instanceof Text) textNodes.push(current)
    current = walker.nextNode()
  }
  for (const node of textNodes) {
    if (!pending.size) break
    replaceMarkersInTextNode(node, pending, anchors)
  }
  if (pending.size) throw new Error('报告图表位置未能还原，请下载原件查看')
  return anchors
}
