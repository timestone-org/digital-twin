/** @fileoverview 点位工具的参数校验、真实配置解析与卡片回执。 */
import type { AssistantToolCall } from '@dt/contracts'
import { isCollectPointCode } from '@dt/contracts'
import { toRaw } from 'vue'
import { getSource, listPoints } from '@/api/collect'
import { BizError } from '@/api/client'
import { searchCollectPoints } from '@/api/collectSearch'
import { readObject, type RunnerStep } from '@/features/ai/turnLoop'

export const POINT_QUERY_MAX_CHARS = 80 // 点位搜索关键词最大字符数
export const SEARCH_POINTS = 'collect.search_points' // 点位搜索工具名
export const WATCH_POINT = 'collect.watch_point' // 实时点位查看工具名
export const LIVE_TOOLS = [SEARCH_POINTS, WATCH_POINT] as const // 支持的采集只读工具列表
// 点位失败时引导改查知识库的统一提示
export const KB_FALLBACK_HINT =
  '若查询日报/周报/月报/年报统计数据（如综合能耗、单耗、产量）、设备操作手册或报警解决方案，请改调 kb.list_bases 与 kb.search 查询知识库。'
// 数据源 UUID 格式校验正则
const SOURCE_ID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

/** 实时点位卡片描述信息。 */
export interface LivePoint {
  kind: 'collect.live.v1'
  node_key: string
  source_id: string
  name: string
  source_name: string
  source_protocol: string | null
  unit: string | null
}

/**
 * 解析并校验点位键中的数据源标识与点位编码。
 * @param nodeKey 点位唯一键
 */
function pointIdentity(
  nodeKey: string,
): { sourceId: string; code: string } | null {
  const separator = nodeKey.indexOf(':')
  if (separator < 1) return null
  const sourceId = nodeKey.slice(0, separator)
  const code = nodeKey.slice(separator + 1)
  return SOURCE_ID.test(sourceId) && isCollectPointCode(code)
    ? { sourceId, code }
    : null
}

/** 解析实时或归档点位身份时的可选校验开关。 */
export interface ResolvePointOptions {
  requireEnabled?: boolean
}

/**
 * 重新读取采集配置并精确解析实时点位信息。
 * @param nodeKey 点位唯一键
 * @param signal 请求取消信号
 * @param options 校验开关，缺省要求数据源已启用
 */
export async function resolveLivePoint(
  nodeKey: string,
  signal?: AbortSignal,
  options?: ResolvePointOptions,
): Promise<LivePoint> {
  const requireEnabled = options?.requireEnabled ?? true
  const identity = pointIdentity(nodeKey)
  if (identity === null)
    throw new Error(
      `点位身份格式不正确，请先调用 collect.search_points 获取真实 node_key；${KB_FALLBACK_HINT}`,
    )
  const { sourceId, code } = identity
  const source = await readSource(sourceId, signal)
  signal?.throwIfAborted()
  requireSourceIdentity(source.id, sourceId)
  const pages = Math.min(10, Math.ceil(source.point_count / 200))
  for (let page = 1; page <= Math.max(1, pages); page += 1) {
    const found = await readPointPage(sourceId, code, page, signal)
    signal?.throwIfAborted()
    const point = found.items.find((one) => one.node_key === nodeKey)
    if (point !== undefined) {
      requirePointSource(point.source_id, sourceId)
      if (requireEnabled && !source.is_enabled)
        throw new Error(
          `数据源尚未启用，无法打开实时卡片（如需查历史归档可改调 collect.query_history）。${KB_FALLBACK_HINT}`,
        )
      return {
        kind: 'collect.live.v1',
        node_key: nodeKey,
        source_id: source.id,
        name: point.name,
        source_name: source.name,
        source_protocol: source.protocol,
        unit: point.unit,
      }
    }
    if (page * found.size >= found.total) break
  }
  throw new Error(
    `点位已不存在，请重新调用 collect.search_points 查找；${KB_FALLBACK_HINT}`,
  )
}

/**
 * 读取采集数据源配置并将业务异常转换为可指导重试的错误。
 * @param sourceId 数据源标识
 * @param signal 请求取消信号
 */
async function readSource(sourceId: string, signal?: AbortSignal) {
  try {
    return await getSource(sourceId, signal)
  } catch (error) {
    rethrowCollectError(error, '读取数据源配置')
  }
}

/**
 * 分页读取指定数据源下的点位配置并转换业务异常。
 * @param sourceId 数据源标识
 * @param code 点位编码
 * @param page 页码
 * @param signal 请求取消信号
 */
async function readPointPage(
  sourceId: string,
  code: string,
  page: number,
  signal?: AbortSignal,
) {
  try {
    return await listPoints({ sourceId, q: code, page, size: 200 }, signal)
  } catch (error) {
    rethrowCollectError(error, '核对点位配置')
  }
}

/**
 * 将平台采集业务异常转换为包含下一步调用建议的错误信息。
 * @param error 捕获到的原始异常
 * @param action 失败的采集操作名称
 */
export function rethrowCollectError(error: unknown, action: string): never {
  if (error instanceof BizError) {
    if (error.status === 403) {
      const reason = error.message || '无采集权限'
      const prefix = reason.includes('无采集权限')
        ? reason
        : `无采集权限（${reason}）`
      throw new Error(
        `${prefix}，无法${action}；${KB_FALLBACK_HINT}若确需现场实时值，请如实告知用户需要采集查看权限。`,
      )
    }
    if (error.status === 404) {
      throw new Error(
        `目标数据源或点位不存在（${error.message}），请重新调用 collect.search_points 查找；${KB_FALLBACK_HINT}`,
      )
    }
    if (error.status >= 500) {
      throw new Error(
        `采集服务暂时不可用（${error.message}），无法${action}；${KB_FALLBACK_HINT}若确需现场仪表数据，请稍后重试或如实说明。`,
      )
    }
  }
  throw error
}

/**
 * 校验返回的数据源标识与期望值一致。
 * @param actual 实际数据源标识
 * @param expected 期望数据源标识
 */
function requireSourceIdentity(actual: string, expected: string): void {
  if (actual !== expected) throw new Error('数据源身份与点位不一致，请重新查找')
}

/**
 * 校验点位所属数据源标识与期望值一致。
 * @param actual 点位实际所属数据源标识
 * @param expected 期望数据源标识
 */
function requirePointSource(actual: string, expected: string): void {
  if (actual !== expected)
    throw new Error('点位所属数据源与身份不一致，请重新查找')
}

/**
 * 执行只读采集客户端工具并返回序列化回执。
 * @param call 客户端工具调用请求
 * @param signal 请求取消信号
 */
export async function runLiveTool(
  call: AssistantToolCall,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted()
  if (call.name === WATCH_POINT) {
    const key = call.arguments.node_key
    if (typeof key !== 'string')
      throw new Error(
        `需要搜索结果中的点位身份 node_key，请先调用 collect.search_points；${KB_FALLBACK_HINT}`,
      )
    return JSON.stringify(await resolveLivePoint(key, signal))
  }
  if (call.name !== SEARCH_POINTS) throw new Error('不支持这个采集工具')
  const { query, source } = searchArguments(call.arguments)
  await requireSearchSource(source, signal)
  let result
  try {
    result = await searchCollectPoints(query.trim(), source, signal)
  } catch (error) {
    rethrowCollectError(error, '检索采集点位')
  }
  signal?.throwIfAborted()
  return JSON.stringify({
    ...result,
    items: result.items.map((one) => ({
      ...one,
      description: one.description?.slice(0, 160) ?? null,
    })),
  })
}

/**
 * 解析并校验工具回执文本中的实时点位描述对象。
 * @param raw 原始工具输出文本
 */
export function parseLivePoint(raw: unknown): LivePoint | null {
  if (typeof raw !== 'string' || raw.length > 1500) return null
  try {
    const value: unknown = JSON.parse(raw)
    return pointFromRecord(readObject(value))
  } catch {
    return null
  }
}

/** 单个工具步骤的实时点位解析缓存条目。 */
interface LivePointStepCache {
  name: string
  state: RunnerStep['state']
  output: RunnerStep['output']
  value: LivePoint | null
}

const livePointCache = new WeakMap<RunnerStep, LivePointStepCache>() // 按步骤对象缓存实时点位回执解析结果

/**
 * 从已成功的查看点位步骤中提取实时点位描述。
 * @param step 对话工具执行步骤
 */
export function livePointOfStep(step: RunnerStep): LivePoint | null {
  const rawStep = toRaw(step)
  const cached = livePointCache.get(rawStep)
  if (
    cached !== undefined &&
    cached.name === step.name &&
    cached.state === step.state &&
    cached.output === step.output
  ) {
    return cached.value
  }
  const value =
    step.name === WATCH_POINT && step.state === 'succeeded'
      ? parseLivePoint(step.output)
      : null
  livePointCache.set(rawStep, {
    name: step.name,
    state: step.state,
    output: step.output,
    value,
  })
  return value
}

/**
 * 校验并提取点位搜索工具的查询词与数据源过滤条件。
 * @param arguments_ 工具调用参数对象
 */
function searchArguments(arguments_: Record<string, unknown>) {
  const query = arguments_.query
  const source = sourceFilter(arguments_.source_id)
  if (typeof query !== 'string' || !query.trim())
    throw new Error('请提供设备名、编号和测量量等查询关键词')
  if (query.trim().length > POINT_QUERY_MAX_CHARS)
    throw new Error(
      '查询过长：请重新提炼2–6个关键词，最多80字，例如「动力换热 2#阀门 开度」。不要附带用途、权限或背景描述。',
    )
  if (
    source !== undefined &&
    query.trim() !== source &&
    query.trim().split(/\s+/).includes(source)
  )
    throw new Error(
      '数据源 UUID 只放在 source_id；请从 query 移除数据源 UUID，仅保留点位编码或设备与测量量关键词后重新调用。',
    )
  return { query, source }
}

/**
 * 从回执记录对象校验并构建实时点位描述。
 * @param row 反序列化后的回执记录
 */
function pointFromRecord(row: Record<string, unknown>): LivePoint | null {
  if (row.kind !== 'collect.live.v1' || typeof row.node_key !== 'string')
    return null
  const identity = pointIdentity(row.node_key)
  if (identity === null) return null
  if (typeof row.name !== 'string' || typeof row.source_name !== 'string')
    return null
  if (row.unit !== null && typeof row.unit !== 'string') return null
  const source = receiptSource(row, identity.sourceId)
  if (source === null) return null
  return {
    kind: 'collect.live.v1',
    node_key: row.node_key,
    source_id: source.id,
    name: row.name,
    source_name: row.source_name,
    source_protocol: source.protocol,
    unit: row.unit,
  }
}

/**
 * 校验并提取回执记录中的数据源标识与协议类型。
 * @param row 反序列化后的回执记录
 * @param sourceId 点位键解析出的数据源标识
 */
function receiptSource(
  row: Record<string, unknown>,
  sourceId: string,
): { id: string; protocol: string | null } | null {
  if (row.source_id !== undefined && row.source_id !== sourceId) return null
  const protocol = row.source_protocol
  if (
    protocol !== undefined &&
    protocol !== null &&
    typeof protocol !== 'string'
  )
    return null
  return {
    id: sourceId,
    protocol: typeof protocol === 'string' ? protocol : null,
  }
}

/**
 * 校验并规范化可选的数据源过滤标识。
 * @param given 原始数据源过滤参数
 */
function sourceFilter(given: unknown): string | undefined {
  if (given === undefined || given === null || given === '') return undefined
  if (
    typeof given !== 'string' ||
    !SOURCE_ID.test(given) ||
    given === '00000000-0000-0000-0000-000000000000'
  ) {
    throw new Error(
      '数据源身份无效：未知数据源时请传null或省略source_id，不要编造UUID或用全零UUID表示全部',
    )
  }
  return given
}

/**
 * 在指定数据源过滤条件时确认该数据源存在。
 * @param source 数据源标识
 * @param signal 请求取消信号
 */
async function requireSearchSource(
  source: string | undefined,
  signal?: AbortSignal,
): Promise<void> {
  if (source === undefined) return
  try {
    await getSource(source, signal)
    signal?.throwIfAborted()
  } catch (error) {
    if (error instanceof BizError && error.status === 404) {
      throw new Error(
        `指定的数据源不存在。若用户没有限定数据源，请省略source_id或传null重新搜索；${KB_FALLBACK_HINT}`,
      )
    }
    rethrowCollectError(error, '校验数据源范围')
  }
}
