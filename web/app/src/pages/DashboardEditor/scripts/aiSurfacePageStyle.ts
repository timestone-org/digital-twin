/**
 * @fileoverview 大屏编辑器助手工作面的整屏外观工具，支持读取与替换大屏级卡片外观默认值。
 */
import { isChromeKey } from '@dt/contracts'
import type { AssistantToolCall, CardChrome } from '@dt/contracts'

import { nodeLabelOf } from '@/features/dashboard/nodeLabel'
import type { SurfaceSnapshot } from '@/features/ai/surfaces'
import type { MetaSurfaceDeps } from './aiSurfaceTypes'

// 整屏外观工具名清单
export const PAGE_STYLE_TOOLS = [
  'dashboard.read_page_style',
  'dashboard.set_page_style',
] as const

const CARD_STYLE = '__cardStyle' // 模块级卡片外观配置键

/**
 * 执行整屏外观相关工具调用，未识别工具名时返回 null。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
export function runPageStyle(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot | null {
  if (call.name === 'dashboard.read_page_style') return readPageStyle(deps)
  if (call.name === 'dashboard.set_page_style') return setPageStyle(deps, call)
  return null
}

/**
 * 读取当前整屏卡片外观默认值及覆盖这些键的节点列表。
 * @param deps 元数据面工具依赖
 */
function readPageStyle(deps: MetaSurfaceDeps): SurfaceSnapshot {
  const card = deps.chrome.card.value
  const keys = Object.keys(card)
  return {
    page_card_style: card,
    stray_keys: keys.filter((key) => !isChromeKey(key)),
    overridden_by: shadowsOf(deps, keys),
    note:
      '每个画布节点自己的 __cardStyle 盖在这一段上面；' +
      '`overridden_by` 里的节点不会跟着整屏变，要改它们得逐个改节点。',
  }
}

/**
 * 整袋替换大屏级卡片外观默认值并报告被覆盖的节点。
 * @param deps 元数据面工具依赖
 * @param call 工具调用请求
 */
function setPageStyle(
  deps: MetaSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const chrome = cardArg(call)
  const keys = Object.keys(chrome)
  deps.chrome.setCard(chrome)
  return {
    ok: true,
    chrome_keys: keys.length,
    overridden_by: shadowsOf(deps, keys),
    note:
      '整屏外观不在撤销栈上，用户按 Ctrl+Z 退不回这一步；' +
      '`overridden_by` 里的节点自己盖了其中几个键，屏上看着像没改到。',
  }
}

/**
 * 查找自身覆盖了指定外观键集合的画布节点列表。
 * @param deps 元数据面工具依赖
 * @param keys 待检查的外观键列表
 */
function shadowsOf(
  deps: MetaSurfaceDeps,
  keys: readonly string[],
): SurfaceSnapshot[] {
  const wanted = new Set(keys)
  const found: SurfaceSnapshot[] = []
  for (const node of deps.editor.nodes.value) {
    const own = Object.keys(objectAt(node.configJson[CARD_STYLE])).filter(
      (key) => wanted.has(key),
    )
    if (own.length === 0) continue
    found.push({
      node_id: node.id,
      label: nodeLabelOf(node, deps.getManifest),
      keys: own,
    })
  }
  return found
}

/**
 * 将未知值安全规范化为浅拷贝普通对象，非对象返回空对象。
 * @param given 待转换的原始值
 */
function objectAt(given: unknown): Record<string, unknown> {
  if (typeof given !== 'object' || given === null || Array.isArray(given)) {
    return {}
  }
  return { ...given }
}

/**
 * 解析并校验整屏卡片外观参数对象。
 * @param call 工具调用请求
 */
function cardArg(call: AssistantToolCall): CardChrome {
  const given = objectAt(call.arguments.chrome)
  const stray = Object.keys(given).filter((key) => !isChromeKey(key))
  if (stray.length > 0) {
    throw new Error(
      `外观键不在词汇表里：${stray.join('、')}；用 dashboard.chrome_keys 看有哪些`,
    )
  }
  const card: CardChrome = {}
  for (const [key, value] of Object.entries(given)) {
    if (isChromeKey(key)) card[key] = value
  }
  return card
}
