/** @fileoverview 三维模型特效插件的列表、详情、导入、发布、弃用、停用、删除与文件地址接口封装。 */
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
  type EffectPluginDetailWire,
  type EffectPluginImportWire,
  type EffectPluginListWire,
  type EffectPluginRef,
  type EffectPluginRefWire,
  type EffectPluginThumbnailWire,
  type EffectPluginVersionWire,
  type EffectPluginWire,
} from './effectPluginsWire'

export type { EffectPluginRef } from './effectPluginsWire'

const PLUGINS_PATH = '/effect-plugins' // 特效插件接口路径前缀
export const MAX_EFFECT_PLUGIN_ZIP_BYTES = 5 * 1024 * 1024 // 特效插件包体积上限（字节）

/**
 * 为请求选项补全平台服务地址。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/** 特效插件列表查询参数。 */
export interface EffectPluginQuery {
  q?: string | undefined
  category?: EffectPluginCategory | undefined
  runtime?: EffectPluginRuntime | undefined
  source?: EffectPluginSource | undefined
  status?: EffectPluginStatus | undefined
  page?: number | undefined
  size?: number | undefined
}

/**
 * 分页查询特效插件列表。
 * @param query 筛选与分页参数
 * @param signal 请求取消信号
 */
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
    await requestData<EffectPluginListWire>(PLUGINS_PATH, onPlatform(opts)),
  )
}

/**
 * 获取单个特效插件及其全部版本详情。
 * @param pluginId 插件标识
 * @param signal 请求取消信号
 */
export async function getEffectPlugin(
  pluginId: string,
  signal?: AbortSignal,
): Promise<EffectPluginDetail> {
  const opts: RequestOptions = signal !== undefined ? { signal } : {}
  return toEffectPluginDetail(
    await requestData<EffectPluginDetailWire>(
      `${PLUGINS_PATH}/${pluginId}`,
      onPlatform(opts),
    ),
  )
}

/**
 * 将字节数组编码为 Base64 字符串。
 * @param bytes 原始字节数组
 */
function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  const chunks: string[] = []
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize)
    chunks.push(String.fromCharCode(...slice))
  }
  return btoa(chunks.join(''))
}

/**
 * 上传并导入特效插件包。
 * @param file 插件压缩包文件
 * @param options 导入选项
 */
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
    await requestData<EffectPluginImportWire>(
      `${PLUGINS_PATH}:import`,
      onPlatform({ method: 'POST', body: payload }),
    ),
  )
}

/**
 * 发布指定插件草稿版本。
 * @param pluginId 插件标识
 * @param version 插件版本号
 */
export async function publishEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<EffectPluginVersion> {
  return toEffectPluginVersion(
    await requestData<EffectPluginVersionWire>(
      `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}:publish`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/**
 * 弃用指定插件版本。
 * @param pluginId 插件标识
 * @param version 插件版本号
 */
export async function deprecateEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<EffectPluginVersion> {
  return toEffectPluginVersion(
    await requestData<EffectPluginVersionWire>(
      `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}:deprecate`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/**
 * 停用指定插件版本。
 * @param pluginId 插件标识
 * @param version 插件版本号
 */
export async function disableEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<EffectPluginVersion> {
  return toEffectPluginVersion(
    await requestData<EffectPluginVersionWire>(
      `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}:disable`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/**
 * 删除无引用的非内置特效插件。
 * @param pluginId 插件标识
 */
export async function deleteEffectPlugin(pluginId: string): Promise<void> {
  await request<null>(
    `${PLUGINS_PATH}/${pluginId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 删除无引用的非内置插件版本。
 * @param pluginId 插件标识
 * @param version 插件版本号
 */
export async function deleteEffectPluginVersion(
  pluginId: string,
  version: string,
): Promise<void> {
  await request<null>(
    `${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 生成指定插件版本的受保护文件前缀地址。
 * @param pluginId 插件标识
 * @param version 插件版本号
 */
export function effectPluginProtectedFileBaseUrl(
  pluginId: string,
  version: string,
): string {
  const base = PLATFORM_BASE_URL.replace(/\/+$/, '')
  return `${base}${PLUGINS_PATH}/${pluginId}/versions/${encodeURIComponent(version)}/files/`
}

/**
 * 查询引用指定特效插件的模型与特效方案摘要列表。
 * @param pluginId 插件标识
 * @param signal 请求取消信号
 */
export async function listEffectPluginReferences(
  pluginId: string,
  signal?: AbortSignal,
): Promise<EffectPluginRef[]> {
  const opts: RequestOptions = signal !== undefined ? { signal } : {}
  const rows = await requestData<EffectPluginRefWire[]>(
    `${PLUGINS_PATH}/${encodeURIComponent(pluginId)}/references`,
    onPlatform(opts),
  )
  return rows.map(toEffectPluginRef)
}

/**
 * 上传或更新特效插件封面图。
 * @param pluginId 插件标识
 * @param dataUrl 封面图片 Data URL
 */
export async function uploadEffectPluginThumbnail(
  pluginId: string,
  dataUrl: string,
): Promise<EffectPlugin> {
  const body: EffectPluginThumbnailWire = { data_url: dataUrl }
  return toEffectPlugin(
    await requestData<EffectPluginWire>(
      `${PLUGINS_PATH}/${encodeURIComponent(pluginId)}:thumbnail`,
      onPlatform({ method: 'POST', body }),
    ),
  )
}

/**
 * 读取受保护的插件包图片并生成临时对象 URL，调用方负责在使用后释放。
 * @param url 图片地址
 * @param signal 请求取消信号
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
