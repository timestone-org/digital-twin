/**
 * @fileoverview 三维模型特效插件 API 封装：列表、详情、导入、发布、弃用、停用、删除与包文件地址。
 */
import type {
  EffectPlugin,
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
import {
  TransportError,
  request,
  requestBytes,
  requestData,
  type RequestOptions,
} from './client'
import {
  toEffectPlugin,
  toEffectPluginDetail,
  toEffectPluginImportResult,
  toEffectPluginList,
  toEffectPluginRef,
  toEffectPluginVersion,
  type EffectPluginRef,
} from './effectPluginsWire'

export type { EffectPluginRef } from './effectPluginsWire'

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

/** 删除无引用的非内置特效插件（含全部版本与包文件）。 */
export async function deleteEffectPlugin(pluginId: string): Promise<void> {
  await request<null>(
    `${PLUGINS_PATH}/${pluginId}`,
    onPlatform({ method: 'DELETE' }),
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

/** 生成草稿试演的受保护文件前缀地址并编码版本号。 */
export function effectPluginProtectedFileBaseUrl(
  pluginId: string,
  version: string,
): string {
  const base = PLATFORM_BASE_URL.replace(/\/+$/, '')
  return `${base}${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}/files/`
}

/** 查询引用某特效插件的全部模型与特效方案摘要。 */
export async function listEffectPluginReferences(
  pluginId: string,
  signal?: AbortSignal,
): Promise<EffectPluginRef[]> {
  const opts: RequestOptions = signal !== undefined ? { signal } : {}
  const rows = await requestData<unknown>(
    `${PLUGINS_PATH}/${encodeURIComponent(pluginId)}/references`,
    onPlatform(opts),
  )
  if (!Array.isArray(rows)) {
    throw new TransportError(0, '插件引用列表数据格式不对')
  }
  return rows.map(toEffectPluginRef)
}

/** 上传或更新特效插件封面图（PNG/WebP Data URL）。 */
export async function uploadEffectPluginThumbnail(
  pluginId: string,
  dataUrl: string,
): Promise<EffectPlugin> {
  return toEffectPlugin(
    await requestData<unknown>(
      `${PLUGINS_PATH}/${encodeURIComponent(pluginId)}:thumbnail`,
      onPlatform({ method: 'POST', body: { data_url: dataUrl } }),
    ),
  )
}

/**
 * 携带 Bearer 令牌读取受保护的插件包图片并转为临时 object URL；
 * 调用方必须在卸载或切换时调用 `URL.revokeObjectURL` 释放。
 */
export async function fetchEffectPluginProtectedImage(
  url: string,
  signal?: AbortSignal,
): Promise<string> {
  const opts: RequestOptions = signal !== undefined ? { signal } : {}
  let blob: Blob
  if (url.startsWith(PLATFORM_BASE_URL)) {
    blob = await requestBytes(
      url.slice(PLATFORM_BASE_URL.length),
      onPlatform(opts),
    )
  } else if (url.startsWith(PLUGINS_PATH)) {
    blob = await requestBytes(url, onPlatform(opts))
  } else {
    blob = await requestBytes(url, { ...opts, baseUrl: '' })
  }
  if (signal?.aborted) {
    throw new DOMException('请求已取消', 'AbortError')
  }
  return URL.createObjectURL(blob)
}
