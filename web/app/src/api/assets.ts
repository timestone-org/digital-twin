/**
 * @fileoverview 素材面的接口封装：类型目录、直传三步、浏览、搜索、改名与删除。
 *
 * ⚠ 直传的第二步**不经过本站 API**：浏览器拿着签好的表单直接 POST 到对象存储。
 * 让字节穿过 API 进程的话，一个 200MB 的模型会把一个 worker 占住几十秒。
 * ⚠ 落库的一律是 `asset:<uuid>` 引用，不是 URL：部署地址一换、桶名一换，
 * 存量配置里那条链接就 404，而没有任何一处会报错。
 * ⚠ 路径写**相对 platform 前缀**的那一段，前缀由 `onPlatform` 铺进 `baseUrl`：
 * 把整条 `/api/v1/platform/...` 当 path 传，客户端会再拼一次缺省的 auth 前缀，
 * 拼出 `/api/v1/auth/api/v1/platform/...`——边缘照样有人接（auth-server），
 * 于是拿回来的是一个 403 的 HTML 页，前端只说得出「服务端响应格式异常」。
 */
import type { AssetKind, ModelEffect } from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'
import { request, requestData } from './client'
import { postUploadForm } from './upload'
import type { UploadOptions } from './upload'
import type { RequestOptions } from './client'

export type { UploadOptions, UploadProgress } from './upload'
import type { Asset, AssetKindSpec, UploadTicket } from './assetsWire'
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

const ASSETS_PATH = '/assets'
// ⚠ 确认/替换含 GB 级服务端对象拷贝（后端最多两段×60s，边缘 130s），客户端预算须严格大于边缘
const ASSET_MUTATION_TIMEOUT_MS = 140_000

export interface AssetUploadOptions extends UploadOptions {
  /** 字节已传到暂存区，即将由服务端校验并确认入库。 */
  onConfirming?: () => void
}

function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/** 一次列表查询的筛选与分页。 */
export interface AssetQuery {
  limit?: number | undefined
  offset?: number | undefined
  /** 名字关键词；服务端不区分大小写，`%` 与 `_` 按字面量处理。 */
  q?: string | undefined
}

/** 列素材，新的在前。 */
export async function listAssets(
  kind?: AssetKind,
  options: AssetQuery = {},
): Promise<Asset[]> {
  const rows = await requestData<unknown[]>(
    ASSETS_PATH,
    onPlatform({
      query: {
        kind,
        // ⚠ 空串收成 undefined 而不是原样发：`q=` 会被拼进地址，而服务端把它
        // 当「不筛」，于是同一份结果对应两个不同的 URL
        q: options.q === undefined || options.q === '' ? undefined : options.q,
        limit: options.limit,
        offset: options.offset,
      },
    }),
  )
  return rows.map(toAsset)
}

/**
 * 把这个模型的各档打回待压缩并重新排队。
 * ⚠ 这是**唯一的重试入口**：worker 压不动时不自动重试（一个压不动的模型重试
 * 一万次也压不动），由人在界面上按这一下。
 * @param assetId 素材 id
 */
export async function recompressAsset(assetId: string): Promise<Asset> {
  return toAsset(
    await requestData<unknown>(
      `${ASSETS_PATH}/${assetId}:recompress`,
      onPlatform({ method: 'POST' }),
    ),
  )
}

/**
 * 改素材的显示名。
 * ⚠ 只动库里的名字：对象键由 `(kind, id)` 推导，引用它的大屏一个字都不用改。
 * @param assetId 素材 id
 * @param name 新的显示名
 */
export async function renameAsset(
  assetId: string,
  name: string,
): Promise<Asset> {
  return toAsset(
    await requestData<unknown>(
      `${ASSETS_PATH}/${assetId}`,
      onPlatform({ method: 'PATCH', body: { name } }),
    ),
  )
}

/** 可上传的类型与各自的类型/大小闸。 */
export async function listAssetKinds(): Promise<AssetKindSpec[]> {
  const rows = await requestData<unknown[]>(
    `${ASSETS_PATH}/kinds`,
    onPlatform(),
  )
  return rows.map(toAssetKindSpec)
}

/** 取一个素材。 */
export async function getAsset(
  assetId: string,
  signal?: AbortSignal,
): Promise<Asset> {
  return toAsset(
    await requestData<unknown>(
      `${ASSETS_PATH}/${assetId}`,
      onPlatform(signal === undefined ? {} : { signal }),
    ),
  )
}

/** 删素材。字节与行一起走，删不存在的素材不是错误。 */
export async function deleteAsset(assetId: string): Promise<void> {
  await request<null>(
    `${ASSETS_PATH}/${assetId}`,
    onPlatform({ method: 'DELETE' }),
  )
}

/** 申请一张直传凭证。**这一步不落行**，没传成不会留下半条记录。 */
export async function presignUpload(
  kind: AssetKind,
  file: File,
): Promise<UploadTicket> {
  return toUploadTicket(
    await requestData<unknown>(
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

/** 确认字节到了：搬进正式前缀并落行。重复调用返回同一个素材。 */
export async function finalizeUpload(
  assetId: string,
  name: string,
): Promise<Asset> {
  return toAsset(
    await requestData<unknown>(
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
 * 浏览器直传：把签好的表单原样 POST 到对象存储。
 *
 * ⚠ **文件字段必须排在最后**：S3 的 POST 语义是「文件之后的字段一律忽略」，
 * 把签名或 key 排到文件后面，存储端读到的就是一份缺字段的表单，回的是一个
 * 含糊的 403，而表单本身看起来完全正确。
 * @param ticket 服务端签发的凭证
 * @param file 用户选的文件
 * @param options 取消信号与进度回调
 */
export function putAssetBytes(
  ticket: UploadTicket,
  file: File,
  options: UploadOptions = {},
): Promise<void> {
  return postUploadForm(ticket.url, ticket.fields, file, options)
}

/** 素材显示名的上限（字符数），与服务端 `AssetName` 一致。 */
export const ASSET_NAME_MAX_LEN = 128

/**
 * 把显示名截到上限，保住扩展名。
 * ⚠ 必须在传字节之前做：服务端在 finalize 才校验长度，超长的话字节传完了才被拒，
 * 这一份就丢了，还在暂存区留下一个孤儿对象。
 * @param name 原始显示名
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
 * 走完整三步，回落库后的素材。
 * @param kind 素材类型
 * @param file 用户选的文件
 * @param options 显示名、取消信号与进度回调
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
 * 文件的内容类型。
 * ⚠ 不少系统对 .glb 给不出类型，浏览器于是填空串；服务端的白名单收了
 * `application/octet-stream` 这一档，这里补上它而不是让请求以空串被 422 拒掉。
 */
export function contentTypeOf(file: File): string {
  return file.type === '' ? 'application/octet-stream' : file.type
}

/** 重新上传模型内容，确认时保留现有名称和引用。 */
export async function replaceAssetFile(
  asset: Asset,
  file: File,
  options: UploadOptions = {},
): Promise<Asset> {
  const ticket = toUploadTicket(
    await requestData<unknown>(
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
    await requestData<unknown>(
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

/** 特效文件大小上限（2 MiB），与服务端 `MAX_EFFECT_BYTES` 一致。 */
export const MAX_MODEL_EFFECT_BYTES = 2 * 1024 * 1024

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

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

/** 读取并预校验本地 `.effect.json` / `.json` 特效文件。 */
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

/** 列出指定三维模型素材的全部特效包。 */
export async function listModelEffects(
  assetId: string,
  signal?: AbortSignal,
): Promise<ModelEffect[]> {
  const rows = await requestData<unknown[]>(
    `${ASSETS_PATH}/${assetId}/effects`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
  return rows.map(toModelEffect)
}

/** 上传一份新的模型特效包。 */
export async function createModelEffect(
  assetId: string,
  payload: {
    name: string
    description?: string
    definition: Record<string, unknown>
  },
): Promise<ModelEffect> {
  return toModelEffect(
    await requestData<unknown>(
      `${ASSETS_PATH}/${assetId}/effects`,
      onPlatform({ method: 'POST', body: payload }),
    ),
  )
}

/** 更新模型特效名称、说明或替换定义正文。 */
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
    await requestData<unknown>(
      `${ASSETS_PATH}/${assetId}/effects/${effectId}`,
      onPlatform({ method: 'PATCH', body: payload }),
    ),
  )
}

/** 读取某模型特效的完整 JSON 定义正文（支持 v1 与 v2）。 */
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

/** 删除一份模型特效。 */
export async function deleteModelEffect(
  assetId: string,
  effectId: string,
): Promise<void> {
  await request<null>(
    `${ASSETS_PATH}/${assetId}/effects/${effectId}`,
    onPlatform({ method: 'DELETE' }),
  )
}
