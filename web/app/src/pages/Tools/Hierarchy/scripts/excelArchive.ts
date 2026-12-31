/** @fileoverview 层级图工作簿的 ZIP 体积校验。 */
import { checkXlsxArchive } from '@/utils/checkXlsxArchive'
import { DomainError } from './graph'

/**
 * 校验 Excel 工作簿压缩包体积与完整性。
 * @param buffer 工作簿二进制数据
 */
export async function checkArchive(buffer: ArrayBuffer): Promise<void> {
  try {
    await checkXlsxArchive(buffer)
  } catch {
    throw new DomainError(
      'Excel 文件内容过大、加密或损坏，请使用精简的 .xlsx 配置',
    )
  }
}
