/** @fileoverview 读取文档内嵌图表数据，不重新查询业务数据。 */
import type { ReportSchemas } from '@dt/contracts'

export const CHART_NS = 'http://schemas.openxmlformats.org/drawingml/2006/chart' // 图表命名空间
const DRAWING_NS = 'http://schemas.openxmlformats.org/drawingml/2006/main' // 绘图命名空间

/**
 * 解析文档 XML 文本并校验格式合法性。
 * @param xml 文档压缩包内的 XML 文本
 */
export function parseWordXml(xml: string): XMLDocument {
  const document = new DOMParser().parseFromString(xml, 'application/xml')
  if (document.getElementsByTagName('parsererror').length)
    throw new Error('报告中的 XML 无法读取')
  return document
}

/**
 * 按命名空间与本地名筛选后代元素。
 * @param parent 查找根节点
 * @param namespace 目标命名空间
 * @param name 元素本地名
 */
export function wordElements(
  parent: Document | Element,
  namespace: string,
  name: string,
): Element[] {
  return Array.from(parent.getElementsByTagName('*')).filter(
    (item) => item.namespaceURI === namespace && item.localName === name,
  )
}

/**
 * 查找指定名称的首个图表命名空间后代元素。
 * @param parent 查找根节点
 * @param name 元素本地名
 */
function first(parent: Element | undefined, name: string): Element | undefined {
  return parent ? wordElements(parent, CHART_NS, name)[0] : undefined
}

/**
 * 读取图表缓存节点中的数值序列。
 * @param parent 缓存父节点
 */
function cachedValues(parent: Element | undefined): (string | null)[] {
  if (!parent) return []
  const count = cacheCount(parent)
  const values: (string | null)[] = Array.from({ length: count }, () => null)
  for (const point of wordElements(parent, CHART_NS, 'pt')) {
    const index = pointIndex(point, count)
    if (index !== null) values[index] = first(point, 'v')?.textContent ?? null
  }
  return values
}

/**
 * 读取并校验图表缓存数据点数量。
 * @param parent 缓存父节点
 */
function cacheCount(parent: Element): number {
  const count = Number(first(parent, 'ptCount')?.getAttribute('val') ?? 0)
  if (!Number.isSafeInteger(count) || count < 0 || count > 20_000)
    throw new Error('报告图表数据量超出预览范围')
  return count
}

/**
 * 解析并校验数据点索引是否位于有效范围内。
 * @param point 数据点元素
 * @param count 缓存总数量
 */
function pointIndex(point: Element, count: number): number | null {
  const index = Number(point.getAttribute('idx'))
  return Number.isSafeInteger(index) && index >= 0 && index < count
    ? index
    : null
}

/**
 * 解析内嵌折线图、柱状图或饼图的图表数据。
 * @param xml 图表 XML 文本
 */
export function readWordChart(xml: string): ReportSchemas['NodeValue'] {
  const document = parseWordXml(xml)
  const root = document.documentElement
  const kind = (['line', 'bar', 'pie'] as const).find((value) =>
    first(root, `${value}Chart`),
  )
  if (!kind) throw new Error('这类 Word 图表暂不支持预览，请下载原件')
  const plot = first(root, `${kind}Chart`)
  if (!plot) throw new Error('报告图表缺少绘图区')
  const title = first(root, 'title')
  const series = wordElements(plot, CHART_NS, 'ser')
  return {
    kind,
    title: title
      ? wordElements(title, DRAWING_NS, 't')
          .map((item) => item.textContent ?? '')
          .join('')
      : '',
    x_axis: 'category',
    categories: cachedValues(series[0] && first(series[0], 'cat')).map(
      (value) => value ?? '',
    ),
    series: series.map((item) => ({
      name: first(first(item, 'tx'), 'v')?.textContent ?? '',
      points: [],
      values: cachedValues(first(item, 'val')).map((value) =>
        value !== null && value.trim() !== '' && Number.isFinite(Number(value))
          ? value
          : null,
      ),
    })),
  }
}
