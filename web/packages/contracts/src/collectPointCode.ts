/** @fileoverview 采集点位编码的字符与长度校验契约。 */
export const COLLECT_POINT_CODE_MAX_LENGTH = 64 // 点位编码最大长度
// 可见 ASCII 字符（排除冒号分隔符）正则
export const COLLECT_POINT_CODE_PATTERN = /^[\x21-\x39\x3b-\x7e]+$/

/**
 * 校验已去除首尾空白的采集点位编码是否合法。
 * @param code 待校验的点位编码
 */
export function isCollectPointCode(code: string): boolean {
  return (
    code.length > 0 &&
    code.length <= COLLECT_POINT_CODE_MAX_LENGTH &&
    COLLECT_POINT_CODE_PATTERN.test(code)
  )
}
