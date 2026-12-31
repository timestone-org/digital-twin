/** @fileoverview OPC UA 地址空间浏览测试夹具，提供常见节点边界形态与展开辅助。 */
import type { CollectBrowseItem, CollectSubtreeItem } from '@dt/contracts'

export const ROOT = '__root__' // 根层级键名

/** 不含数据类型字段的夹具节点定义。 */
type FixtureItem = Omit<CollectBrowseItem, 'data_type'>

/** 父节点地址到该层子节点的映射结构。 */
export type FixtureTree = Record<string, CollectBrowseItem[]>

/**
 * 展开夹具树并返回平铺节点列表与截断标识。
 * @param tree 夹具树
 * @param root 起始节点地址，为 null 时从根开始
 * @param maxNodes 最大展开节点数
 */
export function walkFixture(
  tree: FixtureTree,
  root: string | null,
  maxNodes = 500,
): { items: CollectSubtreeItem[]; is_truncated: boolean } {
  const items: CollectSubtreeItem[] = []
  const pending: (string | null)[] = [root]
  const seen = new Set<string>(root === null ? [] : [root])
  for (let expansions = 0; pending.length > 0; expansions += 1) {
    if (expansions >= maxNodes) return { items, is_truncated: true }
    const parent = pending.shift() ?? null
    absorb(tree[parent ?? ROOT] ?? [], parent, seen, items, pending)
  }
  return { items, is_truncated: false }
}

/**
 * 将当前层子节点收集到平铺结果并将待展开节点加入队列。
 * @param children 当前层子节点列表
 * @param parent 父节点地址
 * @param seen 已访问节点地址集合
 * @param items 收集结果的平铺列表
 * @param pending 待继续展开的节点队列
 */
function absorb(
  children: readonly CollectBrowseItem[],
  parent: string | null,
  seen: Set<string>,
  items: CollectSubtreeItem[],
  pending: (string | null)[],
): void {
  for (const item of children) {
    if (seen.has(item.address)) continue
    seen.add(item.address)
    items.push({ ...item, parent })
    if (!item.is_variable && item.has_children) pending.push(item.address)
  }
}

/**
 * 为夹具节点补齐默认数据类型。
 * @param item 原始夹具节点
 */
function typed(item: FixtureItem): CollectBrowseItem {
  return { ...item, data_type: item.is_variable ? 'float' : null }
}

// 父节点地址到该层条目的映射，缺键表示空层
const SHAPE: Record<string, FixtureItem[]> = {
  __root__: [
    {
      address: 'i=2253',
      name: 'Server',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'ns=2;s=_System',
      name: '_System',
      has_children: true,
      is_variable: false,
    },
  ],
  'i=2253': [
    {
      address: 'i=2254',
      name: 'ServerArray',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2255',
      name: 'NamespaceArray',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2256',
      name: 'ServerStatus',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2267',
      name: 'ServiceLevel',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2994',
      name: 'Auditing',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2268',
      name: 'ServerCapabilities',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'i=2274',
      name: 'ServerDiagnostics',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'i=2295',
      name: 'VendorServerInfo',
      has_children: true,
      is_variable: false,
    },
  ],
  'i=2268': [
    {
      address: 'i=2269',
      name: 'ServerProfileArray',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2271',
      name: 'LocaleIdArray',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2272',
      name: 'MinSupportedSampleRate',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2735',
      name: 'MaxBrowseContinuationPoints',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2736',
      name: 'MaxQueryContinuationPoints',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2737',
      name: 'MaxHistoryContinuationPoints',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=3704',
      name: 'SoftwareCertificates',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2996',
      name: 'ModellingRules',
      has_children: true,
      is_variable: false,
    },
  ],
  'i=2996': [
    {
      address: 'i=83',
      name: 'ExposesItsArray',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'i=78',
      name: 'Mandatory',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'i=79',
      name: 'MandatoryShared',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'i=80',
      name: 'Optional',
      has_children: true,
      is_variable: false,
    },
  ],
  'i=83': [
    {
      address: 'i=114',
      name: 'NamingRule',
      has_children: false,
      is_variable: true,
    },
  ],
  'i=78': [
    {
      address: 'i=112',
      name: 'NamingRule',
      has_children: false,
      is_variable: true,
    },
  ],
  'i=79': [
    {
      address: 'i=116',
      name: 'NamingRule',
      has_children: false,
      is_variable: true,
    },
  ],
  'i=80': [
    {
      address: 'i=113',
      name: 'NamingRule',
      has_children: false,
      is_variable: true,
    },
  ],
  'i=2274': [
    {
      address: 'i=2275',
      name: 'ServerDiagnosticsSummary',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2289',
      name: 'SamplingIntervalDiagnosticsArray',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=2290',
      name: 'SubscriptionDiagnosticsArray',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'i=3706',
      name: 'SessionsDiagnosticsSummary',
      has_children: true,
      is_variable: false,
    },
    {
      address: 'i=2294',
      name: 'EnabledFlag',
      has_children: false,
      is_variable: true,
    },
  ],
  'i=3706': [],
  'i=2295': [],
  'ns=2;s=_System': [
    {
      address: 'ns=2;s=_System._ActiveTagCount',
      name: '_ActiveTagCount',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._ClientCount',
      name: '_ClientCount',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._Date',
      name: '_Date',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._Date_Day',
      name: '_Date_Day',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._Date_DayOfWeek',
      name: '_Date_DayOfWeek',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._Date_Month',
      name: '_Date_Month',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._Date_Year2',
      name: '_Date_Year2',
      has_children: false,
      is_variable: true,
    },
    {
      address: 'ns=2;s=_System._Date_Year4',
      name: '_Date_Year4',
      has_children: false,
      is_variable: true,
    },
  ],
}

// 补齐数据类型后的完整地址空间夹具树
export const REAL_TREE: FixtureTree = Object.fromEntries(
  Object.entries(SHAPE).map(([parent, items]) => [parent, items.map(typed)]),
)
