/** @fileoverview 工作流迁移文件的容量、JSON校验与逻辑请求比较。 */
import { describeError } from '@/composables/useAsyncList'

const MAX_FILE_BYTES = 2 * 1024 * 1024 // 导入文件大小上限（字节）
/** 工作流导入文件校验错误。 */
class ImportFileError extends Error {}

/**
 * 读取并解析上传的工作流 JSON 文件。
 * @param file 待读取的工作流文件
 */
export async function readDocument(file: File): Promise<unknown> {
  if (!file.name.toLowerCase().endsWith('.json'))
    throw new ImportFileError('请选择 JSON 文件')
  if (file.size > MAX_FILE_BYTES)
    throw new ImportFileError('JSON 文件不能超过 2 MB')
  try {
    return JSON.parse((await file.text()).replace(/^\uFEFF/, '')) as unknown
  } catch {
    throw new ImportFileError('文件不是有效的 JSON，请重新选择导出的工作流文件')
  }
}

/**
 * 将工作流导入异常转换为可展示的错误提示。
 * @param caught 捕获的异常对象
 */
export function describeImportError(caught: unknown): string {
  return caught instanceof ImportFileError
    ? caught.message
    : describeError(caught)
}

/**
 * 生成值的规范化 JSON 指纹字符串。
 * @param value 待序列化比较的数据
 */
export function jsonFingerprint(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(jsonFingerprint).join(',')}]`
  if (typeof value === 'object' && value !== null) {
    return `{${Object.keys(value)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${jsonFingerprint(Reflect.get(value, key))}`,
      )
      .join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}
