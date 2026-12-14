/**
 * @fileoverview 运行参数：按 section 读有效值、整组写覆盖值、整组恢复默认。
 *
 * ⚠ 「恢复默认」是删掉覆盖行而不是写回一份默认值：环境变量是永久默认值，
 * 抄一份进库之后运维改 .env 就再也不生效了。
 */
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

/**
 * 提交了目录里没有的键（领域 10），HTTP 400。
 * ⚠ 按码分支，不按 message：文案会改、会翻译。
 */
export const RUNTIME_PARAM_UNKNOWN_CODE = 41020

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

const STANDALONE_SECTIONS: ReadonlySet<RuntimeParamSection> = new Set([
  'opcua',
  'assistant',
  'knowledge',
])

/** 按参数分组选择目标服务前缀。 */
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

/** 把一组参数整体恢复默认，此后它们重新跟随环境变量。 */
export async function resetRuntimeParams(
  section: RuntimeParamSection,
): Promise<RuntimeParamItem[]> {
  const rows = await requestData<RuntimeParamItemWire[]>(
    `${PATHS[section]}/${section}:reset`,
    target(section, { method: 'POST' }),
  )
  return rows.map(toRuntimeParamItem)
}
