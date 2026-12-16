/**
 * @fileoverview 三维模型特效插件 API 封装：列表、详情、导入、发布、弃用、停用、删除与包文件地址。
 */
import type {
  EffectPluginCategory,
  EffectPluginDetail,
  EffectPluginImportResult,
  EffectPluginList,
  EffectPluginRuntime,
  EffectPluginSource,
  EffectPluginStatus,
  EffectPluginVersion,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData, type RequestOptions } from './client'
import {
  toEffectPluginDetail,
  toEffectPluginImportResult,
  toEffectPluginList,
  toEffectPluginVersion,
} from './effectPluginsWire'

const PLUGINS_PATH = '/effect-plugins'
export const MAX_EFFECT_PLUGIN_ZIP_BYTES = 5 * 1024 * 1024

function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

export interface EffectPluginQuery {
  q?: string | undefined
  category?: EffectPluginCategory | undefined
  runtime?: EffectPluginRuntime | undefined
  source?: EffectPluginSource | undefined
  status?: EffectPluginStatus | undefined
  page?: number | undefined
  size?: number | undefined
}

/** 分页查询特效插件列表。 */
export async function listEffectPlugins(
  query: EffectPluginQuery = {},
  signal?: AbortSignal,
): Promise<EffectPluginList> {
  const opts: RequestOptions = {
    query: {
      q: query.q?.trim() || undefined,
      category: query.category,
      runtime: query.runtime,
      source: query.source,
      status: query.status,
      page: query.page,
      size: query.size,
    },
    ...(signal !== undefined ? { signal } : {}),
  }
  return toEffectPluginList(
    await requestData<unknown>(PLUGINS_PATH, onPlatform(opts)),
  )
}

/** 读取单个特效插件及其全部不可变版本。 */
export async function getEffectPlugin(
  pluginId: string,
  signal?: AbortSignal,
): Promise<EffectPluginDetail> {
  const opts: RequestOptions = signal !== undefined ? { signal } : {}
  return toEffectPluginDetail(
    await requestData<unknown>(`${PLUGINS_PATH}/${pluginId}`, onPlatform(opts)),
  )
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(''))
}

/** 导入 `.dtefx.zip` 插件包，经服务端静态安检后入库。 */
export async function importEffectPlugin(
  file: File,
  options: { autoPublish?: boolean; releaseNotes?: string } = {},
): Promise<EffectPluginImportResult> {
  if (file.size <= 0) throw new Error('插件包文件为空')
  if (file.size > MAX_EFFECT_PLUGIN_ZIP_BYTES) {
    throw new Error('插件包体积超过 5 MiB 上限')
  }
  const bytes = new Uint8Array(await file.arrayBuffer())
  const payload = {
    filename: file.name || 'plugin.dtefx.zip',
    archive_base64: bytesToBase64(bytes),
    auto_publish: options.autoPublish === true,
    release_notes: options.releaseNotes?.trim() ?? '',
  }
  return toEffectPluginImportResult(
    await requestData<unknown>(
      `${PLUGINS_PATH}:import`,
      onPlatform({ method: 'POST', body: payload }),
    ),
  )
}

/** 发布插件草稿版本到公开前缀。 */
export async function publishEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<EffectPluginVersion> {
  return toEffectPluginVersion(
    await requestData<unknown>(
      `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}:publish`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/** 弃用插件版本（存量继续运行，不再推荐新选）。 */
export async function deprecateEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<EffectPluginVersion> {
  return toEffectPluginVersion(
    await requestData<unknown>(
      `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}:deprecate`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/** 停用插件版本（禁止新建模型绑定）。 */
export async function disableEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<EffectPluginVersion> {
  return toEffectPluginVersion(
    await requestData<unknown>(
      `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}:disable`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/** 删除无引用的非内置插件版本。 */
export async function deleteEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<void> {
  await request<null>(
    `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/** 受保护插件包文件前缀（供草稿态在素材库内实时试演使用）。 */
export function effectPluginProtectedFileBaseUrl(
  pluginId: string,
  version: string,
): string {
  const base = PLATFORM_BASE_URL.replace(/\/+$/, '')
  return `${base}${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}/files/`
}
