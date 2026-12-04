/** @fileoverview 素材文件预检及模型导入批次，参见 ADR-0015。 */
import { contentTypeOf, type AssetKindSpec } from '@/api/assets'
import { formatSize } from '@/utils/filesize'
import { packageGltf } from './gltfPackaging'

const BINARY_TYPE = 'application/octet-stream'
const GLTF_TYPE = 'model/gltf+json'
const GLB_TYPE = 'model/gltf-binary'
const GLTF_BUFFER_TYPE = 'application/gltf-buffer'
const MODEL_DEPENDENCIES = [
  '.bin',
  '.glbin',
  '.glbuf',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.ktx2',
]

const EXTENSIONS: Readonly<Record<string, readonly string[]>> = {
  [GLB_TYPE]: ['.glb'],
  [GLTF_TYPE]: ['.gltf'],
  'image/png': ['.png'],
  'image/jpeg': ['.jpg', '.jpeg'],
  'image/webp': ['.webp'],
  'image/svg+xml': ['.svg'],
}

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

interface PreparedUploads {
  files: File[]
  remaining: StagedAssetFile[]
  imported: number
  buffers: number
  images: number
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
  const types = spec?.contentTypes.filter((type) => type !== BINARY_TYPE) ?? []
  const extensions = types.flatMap((type) => EXTENSIONS[type] ?? [])
  const options = canImportGltf(spec)
    ? [...extensions, ...MODEL_DEPENDENCIES, GLTF_BUFFER_TYPE]
    : extensions
  return [...options, ...types].join(',')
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

function assetRole(file: File, spec: AssetKindSpec): StagedAssetFile['role'] {
  if (!canImportGltf(spec)) return 'direct'
  const name = file.name.toLowerCase()
  if (file.type === GLTF_TYPE || name.endsWith('.gltf')) return 'gltf'
  if (file.type === GLB_TYPE || name.endsWith('.glb')) return 'direct'
  if (
    file.webkitRelativePath ||
    file.type === GLTF_BUFFER_TYPE ||
    MODEL_DEPENDENCIES.some((suffix) => name.endsWith(suffix))
  ) {
    return 'dependency'
  }
  return 'direct'
}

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

/** 记录原目录路径，并为直传文件补齐浏览器未识别的类型。 */
export function stageAssetFile(
  source: File,
  spec: AssetKindSpec,
  id: number,
): StagedAssetFile {
  const role = assetRole(source, spec)
  const file = role === 'dependency' ? source : uploadFile(source, spec)
  return {
    id,
    source,
    file,
    role,
    error: role === 'dependency' ? '' : preflight(file, spec),
  }
}

/** 把待入库的 glTF 按批次解析为可单独读取的文件。 */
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
  const dependencies = entries.filter((entry) => entry.role === 'dependency')
  const sources = dependencies.map((entry) => entry.source)
  for (const entry of entries) {
    signal.throwIfAborted()
    if (entry.role === 'dependency') continue
    if (entry.error !== '') {
      result.remaining.push(entry)
      continue
    }
    if (entry.role === 'gltf')
      await appendGltf(result, entry, sources, maxBytes, signal)
    else result.files.push(entry.file)
  }
  if (
    result.imported === 0 ||
    result.remaining.some((entry) => entry.role === 'gltf')
  ) {
    result.remaining.push(...dependencies)
  }
  return result
}

async function appendGltf(
  result: PreparedUploads,
  entry: StagedAssetFile,
  sources: readonly File[],
  maxBytes: number,
  signal: AbortSignal,
): Promise<void> {
  try {
    const packaged = await packageGltf(entry.source, sources, maxBytes, signal)
    result.files.push(
      packaged.file === entry.source ? entry.file : packaged.file,
    )
    if (packaged.file !== entry.source) {
      result.imported += 1
      result.buffers += packaged.buffers
      result.images += packaged.images
    }
  } catch (error) {
    signal.throwIfAborted()
    const importError =
      error instanceof Error && error.message
        ? error.message
        : '无法解析 glTF 文件，请检查模型与依赖文件。'
    result.remaining.push({ ...entry, importError })
  }
}
