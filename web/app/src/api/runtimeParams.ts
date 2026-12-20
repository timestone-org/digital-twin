/** @fileoverview 运行参数接口封装，支持按分组读取有效值、保存覆盖值与恢复默认配置。 */
import type { RuntimeParamItem, RuntimeParamSection } from '@dt/contracts'

import {
  ASSISTANT_BASE_URL,
  KNOWLEDGE_BASE_URL,
  OPCUA_BASE_URL,
} from '@/config/app'
import { requestData, type RequestOptions } from './client'
import { onPlatform } from './dashboard'
import type { RuntimeParamItemWire } from './runtimeParamsWire'
import { toRuntimeParamItem } from './runtimeParamsWire'

export const RUNTIME_PARAM_UNKNOWN_CODE = 41020 // 未知运行参数键的业务错误码

// 各参数分组对应的后端接口路径
const PATHS: Record<RuntimeParamSection, string> = {
  opcua: '/runtime-params',
  dashboard: '/runtime-params',
  collect: '/collect-runtime-params',
  archive: '/collect-runtime-params',
  dataset: '/dataset-tables/runtime-params',
  report: '/report-schedules/runtime-params',
  modeling: '/modeling-runtime-params',
  hvac: '/ac-runtime-params',
  live: '/collect-live-runtime-params',
  assistant: '/runtime-params',
  knowledge: '/runtime-params',
}

// 独立部署服务承载的参数分组集合
const STANDALONE_SECTIONS: ReadonlySet<RuntimeParamSection> = new Set([
  'opcua',
  'assistant',
  'knowledge',
])

/**
 * 按参数分组为请求补充目标服务基础地址。
 * @param section 参数分组
 * @param options 原始请求选项
 */
function target(
  section: RuntimeParamSection,
  options: RequestOptions,
): RequestOptions {
  if (section === 'opcua') return { ...options, baseUrl: OPCUA_BASE_URL }
  if (section === 'knowledge')
    return { ...options, baseUrl: KNOWLEDGE_BASE_URL }
  if (section === 'assistant')
    return { ...options, baseUrl: ASSISTANT_BASE_URL }
  return onPlatform(options)
}

/**
 * 读取一组运行参数的当前有效值。
 * @param section 参数分组
 * @param signal 中止本次读取的信号
 */
export async function listRuntimeParams(
  section: RuntimeParamSection,
  signal?: AbortSignal,
): Promise<RuntimeParamItem[]> {
  const options: RequestOptions = STANDALONE_SECTIONS.has(section)
    ? { signal }
    : { query: { section }, signal }
  const rows = await requestData<RuntimeParamItemWire[]>(
    PATHS[section],
    target(section, options),
  )
  return rows.map(toRuntimeParamItem)
}

/**
 * 写一组覆盖值，出参是写入后的全量状态。
 * @param section 参数分组
 * @param values 键名到覆盖值；只提交要改的项，没提交的不动
 */
export async function saveRuntimeParams(
  section: RuntimeParamSection,
  values: Record<string, unknown>,
): Promise<RuntimeParamItem[]> {
  const rows = await requestData<RuntimeParamItemWire[]>(
    `${PATHS[section]}/${section}`,
    target(section, { method: 'PUT', body: { values } }),
  )
  return rows.map(toRuntimeParamItem)
}

/**
 * 将指定分组的运行参数整体恢复为默认值。
 * @param section 参数分组
 */
export async function resetRuntimeParams(
  section: RuntimeParamSection,
): Promise<RuntimeParamItem[]> {
  const rows = await requestData<RuntimeParamItemWire[]>(
    `${PATHS[section]}/${section}:reset`,
    target(section, { method: 'POST' }),
  )
  return rows.map(toRuntimeParamItem)
}
