/**
 * @fileoverview 素材管理接口封装，提供类型目录查询、直传凭证签发、上传确认、列表检索、改名、替换、删除及模型特效管理能力。
 */
import type { AssetKind, ModelEffect } from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData } from './client'
import { postUploadForm } from './upload'
import type { UploadOptions } from './upload'
import type { RequestOptions } from './client'

export type { UploadOptions, UploadProgress } from './upload'
import type {
  Asset,
  AssetKindSpec,
  AssetKindWire,
  AssetWire,
  ModelEffectWire,
  UploadTicket,
  UploadTicketWire,
} from './assetsWire'
import {
  toAsset,
  toAssetKindSpec,
  toModelEffect,
  toUploadTicket,
} from './assetsWire'

export type { ModelEffect } from '@dt/contracts'
export type {
  Asset,
  AssetKindSpec,
  AssetVariant,
  UploadTicket,
  VariantStatus,
} from './assetsWire'

const ASSETS_PATH = '/assets' // 素材接口基础路径
const ASSET_MUTATION_TIMEOUT_MS = 140_000 // 素材确认与替换请求超时毫秒数

/** 素材上传选项。 */
export interface AssetUploadOptions extends UploadOptions {
  /** 文件上传完成进入服务端确认阶段时触发。 */
  onConfirming?: () => void
}

/**
 * 为请求补充平台服务基础地址。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/** 素材列表查询的筛选与分页参数。 */
export interface AssetQuery {
  limit?: number | undefined
  offset?: number | undefined
  /** 名称关键词筛选。 */
  q?: string | undefined
}

/**
 * 按类型和筛选条件查询素材列表。
 * @param kind 素材类型筛选
 * @param options 关键词与分页选项
 */
export async function listAssets(
  kind?: AssetKind,
  options: AssetQuery = {},
): Promise<Asset[]> {
  const rows = await requestData<AssetWire[]>(
    ASSETS_PATH,
    onPlatform({
      query: {
        kind,
        q: options.q === undefined || options.q === '' ? undefined : options.q,
        limit: options.limit,
        offset: options.offset,
      },
    }),
  )
  return rows.map(toAsset)
}

/**
 * 触发指定模型的压缩档重新排队处理。
 * @param assetId 素材标识
 */
export async function recompressAsset(assetId: string): Promise<Asset> {
  return toAsset(
    await requestData<AssetWire>(
      `${ASSETS_PATH}/${assetId}:recompress`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/**
 * 修改指定素材的显示名称。
 * @param assetId 素材标识
 * @param name 新的显示名称
 */
export async function renameAsset(
  assetId: string,
  name: string,
): Promise<Asset> {
  return toAsset(
    await requestData<AssetWire>(
      `${ASSETS_PATH}/${assetId}`,
      onPlatform({ method: 'PATCH', body: { name } }),
    ),
  )
}

/** 查询可上传的素材类型及限制规则。 */
export async function listAssetKinds(): Promise<AssetKindSpec[]> {
  const rows = await requestData<AssetKindWire[]>(
    `${ASSETS_PATH}/kinds`,
    onPlatform(),
  )
  return rows.map(toAssetKindSpec)
}

/**
 * 获取单个素材详情。
 * @param assetId 素材标识
 * @param signal 请求取消信号
 */
export async function getAsset(
  assetId: string,
  signal?: AbortSignal,
): Promise<Asset> {
  return toAsset(
    await requestData<AssetWire>(
      `${ASSETS_PATH}/${assetId}`,
      onPlatform(signal === undefined ? {} : { signal }),
    ),
  )
}

/**
 * 删除指定素材。
 * @param assetId 素材标识
 */
export async function deleteAsset(assetId: string): Promise<void> {
  await request<null>(
    `${ASSETS_PATH}/${assetId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/**
 * 申请素材直传表单凭证。
 * @param kind 素材类型
 * @param file 待上传文件
 */
export async function presignUpload(
  kind: AssetKind,
  file: File,
): Promise<UploadTicket> {
  return toUploadTicket(
    await requestData<UploadTicketWire>(
      `${ASSETS_PATH}:presign-upload`,
      onPlatform({
        method: 'POST',
        body: {
          kind,
          content_type: contentTypeOf(file),
          size_bytes: file.size,
        },
      }),
    ),
  )
}

/**
 * 确认直传完成并完成素材入库。
 * @param assetId 素材标识
 * @param name 素材显示名称
 */
export async function finalizeUpload(
  assetId: string,
  name: string,
): Promise<Asset> {
  return toAsset(
    await requestData<AssetWire>(
      `${ASSETS_PATH}/${assetId}:finalize`,
      onPlatform({
        method: 'POST',
        body: { name },
        timeoutMs: ASSET_MUTATION_TIMEOUT_MS,
      }),
    ),
  )
}

/**
 * 使用签发凭证将文件直传至目标存储。
 * @param ticket 直传表单凭证
 * @param file 待上传文件
 * @param options 取消信号与进度回调
 */
export function putAssetBytes(
  ticket: UploadTicket,
  file: File,
  options: UploadOptions = {},
): Promise<void> {
  return postUploadForm(ticket.url, ticket.fields, file, options)
}

export const ASSET_NAME_MAX_LEN = 128 // 素材显示名最大字符数

/**
 * 将素材显示名称裁剪至最大长度并尽量保留扩展名。
 * @param name 原始显示名称
 */
export function clampAssetName(name: string): string {
  const chars = Array.from(name)
  if (chars.length <= ASSET_NAME_MAX_LEN) return name
  const dot = name.lastIndexOf('.')
  const ext = dot > 0 ? Array.from(name.slice(dot)) : []
  const keep = ext.length < ASSET_NAME_MAX_LEN ? ext : []
  return [...chars.slice(0, ASSET_NAME_MAX_LEN - keep.length), ...keep].join('')
}

/**
 * 执行完整素材上传流程并返回入库后的素材信息。
 * @param kind 素材类型
 * @param file 待上传文件
 * @param options 名称、取消信号与回调选项
 */
export async function uploadAsset(
  kind: AssetKind,
  file: File,
  options: AssetUploadOptions = {},
): Promise<Asset> {
  const name = clampAssetName(options.name?.trim() || file.name)
  const ticket = await presignUpload(kind, file)
  await putAssetBytes(ticket, file, options)
  if (options.signal?.aborted === true) {
    throw new DOMException('上传已取消', 'AbortError')
  }
  options.onConfirming?.()
  return finalizeUpload(ticket.assetId, name)
}

/**
 * 解析文件的内容类型，缺失时回退为通用二进制流类型。
 * @param file 目标文件
 */
export function contentTypeOf(file: File): string {
  return file.type === '' ? 'application/octet-stream' : file.type
}

/**
 * 替换现有模型素材的文件内容并保留既有名称与引用。
 * @param asset 待替换的目标素材
 * @param file 新的模型文件
 * @param options 取消信号与进度回调
 */
export async function replaceAssetFile(
  asset: Asset,
  file: File,
  options: UploadOptions = {},
): Promise<Asset> {
  const ticket = toUploadTicket(
    await requestData<UploadTicketWire>(
      `${ASSETS_PATH}/${asset.id}:presign-replacement`,
      onPlatform({
        method: 'POST',
        body: {
          kind: asset.kind,
          content_type: contentTypeOf(file),
          size_bytes: file.size,
        },
      }),
    ),
  )
  await putAssetBytes(ticket, file, options)
  return toAsset(
    await requestData<AssetWire>(
      `${ASSETS_PATH}/${asset.id}:replace`,
      onPlatform({
        method: 'POST',
        body: {
          upload_id: ticket.assetId,
          expected_checksum: asset.checksum,
        },
        timeoutMs: ASSET_MUTATION_TIMEOUT_MS,
      }),
    ),
  )
}

export const MAX_MODEL_EFFECT_BYTES = 2 * 1024 * 1024 // 模型特效文件最大字节数

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 读取并校验特效文件内容为 JSON 对象。
 * @param file 特效文件
 */
async function readEffectJson(file: File): Promise<Record<string, unknown>> {
  if (file.size <= 0) throw new Error('特效文件为空')
  if (file.size > MAX_MODEL_EFFECT_BYTES)
    throw new Error('特效文件超出 2 MiB 上限')
  let parsed: unknown
  try {
    parsed = JSON.parse(await file.text())
  } catch {
    throw new Error('无法解析 JSON，请检查特效文件格式')
  }
  if (!isJsonObject(parsed)) {
    throw new Error('特效文件根节点必须是 JSON 对象')
  }
  return parsed
}

/**
 * 解析并预校验本地模型特效文件。
 * @param file 特效 JSON 文件
 */
export async function parseModelEffectFile(file: File): Promise<{
  name: string
  description: string
  definition: Record<string, unknown>
}> {
  const parsed = await readEffectJson(file)
  if (parsed.schemaVersion !== 1 && parsed.schemaVersion !== 2) {
    throw new Error('特效文件缺少或不支持 schemaVersion（当前支持版本 1 / 2）')
  }
  const rawName = typeof parsed.name === 'string' ? parsed.name.trim() : ''
  const fallback = file.name.replace(/(\.effect)?\.json$/i, '').trim()
  const rawDesc =
    typeof parsed.description === 'string' ? parsed.description.trim() : ''
  return {
    name: clampAssetName(rawName || fallback || '模型特效'),
    description: rawDesc,
    definition: parsed,
  }
}

/**
 * 查询指定模型素材关联的全部特效摘要。
 * @param assetId 模型素材标识
 * @param signal 请求取消信号
 */
export async function listModelEffects(
  assetId: string,
  signal?: AbortSignal,
): Promise<ModelEffect[]> {
  const rows = await requestData<ModelEffectWire[]>(
    `${ASSETS_PATH}/${assetId}/effects`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
  return rows.map(toModelEffect)
}

/**
 * 为指定模型素材创建新的特效定义。
 * @param assetId 模型素材标识
 * @param payload 特效名称、说明与定义内容
 */
export async function createModelEffect(
  assetId: string,
  payload: {
    name: string
    description?: string
    definition: Record<string, unknown>
  },
): Promise<ModelEffect> {
  return toModelEffect(
    await requestData<ModelEffectWire>(
      `${ASSETS_PATH}/${assetId}/effects`,
      onPlatform({ method: 'POST', body: payload }),
    ),
  )
}

/**
 * 更新指定模型特效的名称、说明或定义内容。
 * @param assetId 模型素材标识
 * @param effectId 特效标识
 * @param payload 待更新字段
 */
export async function updateModelEffect(
  assetId: string,
  effectId: string,
  payload: {
    name?: string
    description?: string
    definition?: Record<string, unknown>
  },
): Promise<ModelEffect> {
  return toModelEffect(
    await requestData<ModelEffectWire>(
      `${ASSETS_PATH}/${assetId}/effects/${effectId}`,
      onPlatform({ method: 'PATCH', body: payload }),
    ),
  )
}

/**
 * 获取指定模型特效的完整定义对象。
 * @param assetId 模型素材标识
 * @param effectId 特效标识
 * @param signal 请求取消信号
 */
export async function getModelEffectDefinition(
  assetId: string,
  effectId: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const raw = await requestData<unknown>(
    `${ASSETS_PATH}/${assetId}/effects/${effectId}/definition`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
  if (!isJsonObject(raw)) {
    throw new Error('模型特效定义正文格式异常')
  }
  return raw
}

/**
 * 删除指定的模型特效。
 * @param assetId 模型素材标识
 * @param effectId 特效标识
 */
export async function deleteModelEffect(
  assetId: string,
  effectId: string,
): Promise<void> {
  await request<null>(
    `${ASSETS_PATH}/${assetId}/effects/${effectId}`,
    onPlatform({ method: 'DELETE' }),
  )
}
