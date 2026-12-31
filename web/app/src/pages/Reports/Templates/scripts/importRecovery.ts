/** @fileoverview 当前账号在本标签页的 Word 导入恢复记录，不保存文档与凭据。 */
/** 导入恢复记录结构。 */
export interface ImportRecovery {
  jobId: string
  name: string
  code: string
}
/**
 * 生成账号对应的导入恢复记录键名。
 * @param userId 账号标识
 */
function key(userId: string): string {
  return `dt.report-import:${encodeURIComponent(userId)}`
}
/**
 * 判断值是否为长度合法的文本。
 * @param value 待校验值
 */
function boundedText(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 1000
}
/**
 * 判断值是否为普通对象记录。
 * @param value 待校验值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
/**
 * 判断值是否为合法的任务标识。
 * @param value 待校验值
 */
function validJob(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 100
}
/**
 * 判断值是否符合导入恢复记录结构。
 * @param value 待校验值
 */
function isRecovery(value: unknown): value is ImportRecovery {
  if (!isRecord(value)) return false
  return (
    validJob(value['jobId']) &&
    boundedText(value['name']) &&
    boundedText(value['code'])
  )
}
/**
 * 读取指定账号的导入恢复记录；不存在或无效时返回空值。
 * @param userId 账号标识
 */
export function readImportRecovery(
  userId: string | null,
): ImportRecovery | null {
  if (!userId) return null
  try {
    const raw = window.sessionStorage.getItem(key(userId))
    const value: unknown = raw === null ? null : JSON.parse(raw)
    return isRecovery(value)
      ? { jobId: value.jobId, name: value.name, code: value.code }
      : null
  } catch {
    return null
  }
}
/**
 * 保存或清除指定账号的导入恢复记录，返回是否写入成功。
 * @param userId 账号标识
 * @param recovery 恢复记录，为空时清除
 */
export function writeImportRecovery(
  userId: string | null,
  recovery: ImportRecovery | null,
): boolean {
  if (!userId) return false
  try {
    if (recovery)
      window.sessionStorage.setItem(key(userId), JSON.stringify(recovery))
    else window.sessionStorage.removeItem(key(userId))
    return true
  } catch {
    return false
  }
}
