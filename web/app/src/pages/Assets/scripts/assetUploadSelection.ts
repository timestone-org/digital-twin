/** @fileoverview 素材文件预检与模型导入批次准备。 */
import { contentTypeOf, type AssetKindSpec } from '@/api/assets'
import { formatSize } from '@/utils/filesize'
import {
  MAX_GLTF_JSON_BYTES,
  packageGltf,
  type GltfPackage,
} from './gltfPackaging'

const BINARY_TYPE = 'application/octet-stream' // 通用二进制 MIME 类型
const GLTF_TYPE = 'model/gltf+json' // glTF 模型 MIME 类型
const GLB_TYPE = 'model/gltf-binary' // GLB 模型 MIME 类型

// 各 MIME 类型对应的合法文件扩展名列表
const EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  [GLB_TYPE]: ['.glb'],
  [GLTF_TYPE]: ['.gltf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/svg+xml': ['.svg'],
}

/** 待上传或待打包的本地素材暂存项。 */
export interface StagedAssetFile {
  id: number
  source: File
  file: File
  role: 'gltf' | 'dependency' | 'direct'
  error: string
  importError?: string
}

/** 文件夹选取保留相对路径。 @param file 原始选取项 */
export function selectedAssetPath(file: File): string {
  return file.webkitRelativePath || file.name
}

/** 标识文件夹选择的根路径。 @param file 原始选取项 */
export function selectedAssetFolder(file: File): string | undefined {
  return file.webkitRelativePath?.split('/')[0] || undefined
}

/** 判断 glTF 是否超出浏览器打包上限。 @param entry 待上传项 */
export function exceedsGltfPackagingLimit(entry: StagedAssetFile): boolean {
  return (
    entry.role === 'gltf' &&
    entry.error === '' &&
    entry.source.size > MAX_GLTF_JSON_BYTES
  )
}

/** 批次预检后的待上传文件与未就绪项汇总。 */
interface PreparedUploads {
  files: File[]
  remaining: StagedAssetFile[]
  imported: number
  buffers: number
  images: number
}

/** glTF 批次打包后的引用与结果映射。 */
interface PreparedGltf {
  referenced: Set<string>
  ready: Map<number, GltfPackage>
  failed: Map<number, StagedAssetFile>
}

/** 目录中的源模型会打包成后端允许的 GLB。 @param spec 当前素材类型 */
export function canImportGltf(spec: AssetKindSpec | null): boolean {
  return (
    spec?.kind === 'model' &&
    spec.contentTypes.includes(GLTF_TYPE) &&
    spec.contentTypes.includes(GLB_TYPE)
  )
}

/** 供本地文件选择器使用的后缀和媒体类型。 @param spec 当前素材类型 */
export function uploadAccept(spec: AssetKindSpec | null): string {
  if (canImportGltf(spec)) return ''
  const types = spec?.contentTypes.filter((type) => type !== BINARY_TYPE) ?? []
  const extensions = types.flatMap((type) => EXTENSIONS[type] ?? [])
  return [...extensions, ...types].join(',')
}

/** 显示可独立入库的文件格式。 @param spec 当前素材类型 */
export function uploadFormats(spec: AssetKindSpec | null): string {
  return (
    spec?.contentTypes
      .filter((type) => type !== BINARY_TYPE)
      .flatMap((type) => EXTENSIONS[type] ?? [type])
      .join('、') ?? ''
  )
}

/**
 * 判定单个文件在当前素材类型下的上传角色。
 * @param file 待检查文件
 * @param spec 当前素材类型规范
 */
function assetRole(file: File, spec: AssetKindSpec): StagedAssetFile['role'] {
  if (!canImportGltf(spec)) return 'direct'
  const name = file.name.toLowerCase()
  if (file.type === GLTF_TYPE || name.endsWith('.gltf')) return 'gltf'
  if (file.type === GLB_TYPE || name.endsWith('.glb')) return 'direct'
  return 'dependency'
}

/**
 * 按扩展名补全通用二进制或 JSON 文件的媒体类型。
 * @param file 待检查文件
 * @param spec 当前素材类型规范
 */
function uploadFile(file: File, spec: AssetKindSpec): File {
  const supplied = contentTypeOf(file)
  const name = file.name.toLowerCase()
  const inferred = spec.contentTypes.find((type) =>
    EXTENSIONS[type]?.some((extension) => name.endsWith(extension)),
  )
  const isGeneric =
    supplied === BINARY_TYPE ||
    (supplied === 'application/json' && inferred === GLTF_TYPE)
  if (!isGeneric || inferred === undefined) return file
  return new File([file], file.name, {
    type: inferred,
    lastModified: file.lastModified,
  })
}

/**
 * 校验单个文件是否非空、未超限且格式受支持。
 * @param file 待校验文件
 * @param spec 当前素材类型规范
 */
function preflight(file: File, spec: AssetKindSpec): string {
  if (file.size === 0) return '文件为空，请重新导出后选择。'
  if (file.size > spec.maxBytes) {
    return `超过单个文件上限 ${formatSize(spec.maxBytes)}。`
  }
  if (!spec.contentTypes.includes(contentTypeOf(file))) {
    return `文件格式无法识别或不受支持，请选择 ${uploadFormats(spec)} 文件。`
  }
  return ''
}

/**
 * 记录待上传文件并执行初始格式与体积预检。
 * @param source 原始选择文件
 * @param spec 当前素材类型规范
 * @param id 暂存项标识
 */
export function stageAssetFile(
  source: File,
  spec: AssetKindSpec,
  id: number,
): StagedAssetFile {
  const role = assetRole(source, spec)
  const file = role === 'dependency' ? source : uploadFile(source, spec)
  const entry: StagedAssetFile = {
    id,
    source,
    file,
    role,
    error: role === 'dependency' ? '' : preflight(file, spec),
  }
  if (exceedsGltfPackagingLimit(entry)) {
    entry.importError = `glTF 超过本地打包上限 ${formatSize(MAX_GLTF_JSON_BYTES)}。请单独选择自包含的 glTF，或将含依赖的模型导出为 GLB。`
  }
  return entry
}

/**
 * 将一批暂存素材整理为可上传文件列表与待处理余项。
 * @param entries 暂存素材列表
 * @param maxBytes 单文件体积上限
 * @param signal 取消信号
 */
export async function prepareAssetUploads(
  entries: readonly StagedAssetFile[],
  maxBytes: number,
  signal: AbortSignal,
): Promise<PreparedUploads> {
  const result: PreparedUploads = {
    files: [],
    remaining: [],
    imported: 0,
    buffers: 0,
    images: 0,
  }
  if (entries.some(exceedsGltfPackagingLimit)) {
    result.remaining = [...entries]
    return result
  }
  const gltf = await prepareGltf(entries, maxBytes, signal)
  const dependencies: StagedAssetFile[] = []
  for (const entry of entries) {
    if (
      entry.role === 'dependency' ||
      gltf.referenced.has(selectedAssetPath(entry.source))
    ) {
      const { id, source } = entry
      dependencies.push({
        id,
        source,
        file: source,
        role: 'dependency',
        error: '',
      })
    } else {
      appendUpload(
        result,
        entry,
        gltf.ready.get(entry.id),
        gltf.failed.get(entry.id),
      )
    }
  }
  if (
    result.imported === 0 ||
    result.remaining.some((entry) => entry.role === 'gltf')
  ) {
    result.remaining.push(...dependencies)
  }
  return result
}

/**
 * 解析并打包批次中的 glTF 源模型及其引用依赖。
 * @param entries 暂存素材列表
 * @param maxBytes 单文件体积上限
 * @param signal 取消信号
 */
async function prepareGltf(
  entries: readonly StagedAssetFile[],
  maxBytes: number,
  signal: AbortSignal,
): Promise<PreparedGltf> {
  const sources = entries.map((entry) => entry.source)
  const referenced = new Set<string>()
  const ready = new Map<number, GltfPackage>()
  const failed = new Map<number, StagedAssetFile>()
  for (const entry of entries) {
    signal.throwIfAborted()
    if (entry.role !== 'gltf' || entry.error !== '') continue
    try {
      ready.set(
        entry.id,
        await packageGltf(entry.source, sources, maxBytes, signal, referenced),
      )
    } catch (error) {
      signal.throwIfAborted()
      const importError =
        error instanceof Error && error.message
          ? error.message
          : '无法解析 glTF 文件，请检查模型与依赖文件。'
      failed.set(entry.id, { ...entry, importError })
    }
  }
  return { referenced, ready, failed }
}

/**
 * 将单项预检或打包结果归入上传列表或余项列表。
 * @param result 汇总结果对象
 * @param entry 暂存素材项
 * @param packaged 打包成功产物
 * @param failed 打包失败记录
 */
function appendUpload(
  result: PreparedUploads,
  entry: StagedAssetFile,
  packaged: GltfPackage | undefined,
  failed: StagedAssetFile | undefined,
): void {
  if (failed !== undefined || entry.error !== '') {
    result.remaining.push(failed ?? entry)
    return
  }
  if (packaged === undefined || packaged.file === entry.source) {
    result.files.push(entry.file)
    return
  }
  result.files.push(packaged.file)
  result.imported += 1
  result.buffers += packaged.buffers
  result.images += packaged.images
}
