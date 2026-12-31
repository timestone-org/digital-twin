/** @fileoverview 判断平台来源路径是否指向仅支持游标分页的记录接口。 */
/**
 * 判断给定路径是否为台账记录游标接口路径。
 * @param value 待校验的路径值
 */
export function isCursorPlatformPath(value: unknown): boolean {
  return (
    typeof value === 'string' &&
    /^\/api\/v1\/platform\/dataset-tables\/[^/]+\/records\/?$/.test(value)
  )
}
