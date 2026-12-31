/** @fileoverview 插件包内文件的地址解析、安全路径校验与可选完整性核验。 */
import { resolveTwinEffectPluginFileUrl } from '../host'
import type { EffectPluginInstanceSpec, ResourceTracker } from './pluginTypes'

/**
 * 检测字符串是否包含 ASCII 控制字符。
 * @param value 待检测字符串
 */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i)
    if (code < 0x20 || code === 0x7f) return true
  }
  return false
}

/**
 * 规整并校验插件包内相对路径的合法性。
 * @param relPath 原始相对路径
 */
function normalizeRelPath(relPath: string): string {
  const cleaned = relPath.trim().replace(/^\/+/, '')
  const segments = cleaned.split('/')
  if (
    cleaned === '' ||
    /[\\?#%]/.test(cleaned) ||
    hasControlChar(cleaned) ||
    /^[a-z]+:/i.test(cleaned) ||
    segments.some((seg) => seg === '' || seg === '.' || seg === '..')
  ) {
    throw new Error(`非法插件资源路径：${relPath}`)
  }
  return cleaned
}

/**
 * 对相对路径的每个路径段执行 URL 编码。
 * @param relPath 规整后的相对路径
 */
function encodePathSegments(relPath: string): string {
  return relPath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/')
}

/**
 * 解析插件包内指定文件的可请求地址。
 * @param spec 插件实例规范
 * @param relPath 包内相对路径
 */
export function resolvePluginBundleFileUrl(
  spec: EffectPluginInstanceSpec,
  relPath: string,
): string {
  const clean = normalizeRelPath(relPath)
  if (spec.baseUrl !== undefined && spec.baseUrl.trim() !== '') {
    const base = spec.baseUrl.endsWith('/') ? spec.baseUrl : `${spec.baseUrl}/`
    return `${base}${encodePathSegments(clean)}`
  }
  const resolved = resolveTwinEffectPluginFileUrl(
    spec.pluginId,
    spec.pluginVersion,
    clean,
  )
  if (resolved === '') {
    throw new Error(`无法解析插件文件地址：${spec.pluginSlug}/${clean}`)
  }
  return resolved
}

/**
 * 计算字节缓冲区的 SHA-256 十六进制摘要。
 * @param buffer 待摘要数据
 */
async function computeSha256Hex(buffer: ArrayBuffer): Promise<string | null> {
  if (typeof crypto === 'undefined' || crypto.subtle === undefined) return null
  const digest = await crypto.subtle.digest('SHA-256', buffer)
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

/**
 * 校验文件内容摘要是否与插件清单记录一致。
 * @param spec 插件实例规范
 * @param relPath 包内相对路径
 * @param buffer 文件内容字节缓冲区
 */
async function verifyExpectedHash(
  spec: EffectPluginInstanceSpec,
  relPath: string,
  buffer: ArrayBuffer,
): Promise<void> {
  const stamped = spec.files.find((item) => item.path === relPath)
  if (stamped === undefined || stamped.sha256 === '') return
  const actual = await computeSha256Hex(buffer)
  if (actual !== null && actual !== stamped.sha256) {
    throw new Error(`插件文件完整性校验失败：${relPath}`)
  }
}

/** 受控插件资源加载器接口。 */
export interface PluginAssetLoader {
  /**
   * 加载指定相对路径的 UTF-8 文本内容。
   * @param relPath 包内相对路径
   * @param signal 可选取消信号
   */
  loadText(relPath: string, signal?: AbortSignal): Promise<string>
  /**
   * 加载指定相对路径的文件并返回受托管的对象地址。
   * @param relPath 包内相对路径
   * @param signal 可选取消信号
   */
  loadBlobUrl(relPath: string, signal?: AbortSignal): Promise<string>
}

/**
 * 构建限定在当前插件包路径前缀内的受控资源加载器。
 * @param spec 插件实例规范
 * @param tracker 资源回收跟踪器
 * @param fetchHeaders 可选附加请求头
 */
export function createPluginAssetLoader(
  spec: EffectPluginInstanceSpec,
  tracker: ResourceTracker,
  fetchHeaders?: Readonly<Record<string, string>>,
): PluginAssetLoader {
  /**
   * 拉取插件包内文件并执行完整性校验。
   * @param relPath 包内相对路径
   * @param signal 可选取消信号
   */
  const fetchChecked = async (
    relPath: string,
    signal?: AbortSignal,
  ): Promise<{ buffer: ArrayBuffer; contentType: string }> => {
    const clean = normalizeRelPath(relPath)
    const url = resolvePluginBundleFileUrl(spec, clean)
    const init: RequestInit = {}
    if (signal !== undefined) init.signal = signal
    if (fetchHeaders !== undefined) init.headers = fetchHeaders
    const response = await fetch(url, init)
    if (!response.ok) {
      throw new Error(`拉取插件文件失败（HTTP ${response.status}）：${clean}`)
    }
    const buffer = await response.arrayBuffer()
    await verifyExpectedHash(spec, clean, buffer)
    return {
      buffer,
      contentType:
        response.headers.get('content-type') ?? 'application/octet-stream',
    }
  }

  return {
    loadText: async (relPath, signal) => {
      const { buffer } = await fetchChecked(relPath, signal)
      return new TextDecoder('utf-8').decode(buffer)
    },
    loadBlobUrl: async (relPath, signal) => {
      const { buffer, contentType } = await fetchChecked(relPath, signal)
      const blob = new Blob([buffer], { type: contentType })
      return tracker.trackBlobUrl(URL.createObjectURL(blob))
    },
  }
}
