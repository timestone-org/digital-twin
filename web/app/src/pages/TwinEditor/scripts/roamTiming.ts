/** @fileoverview 漫游时长在秒与毫秒单位之间的换算。 */

const MS_PER_S = 1000 // 每秒毫秒数
const MS_PER_TENTH = 100 // 每 0.1 秒毫秒数
const TENTHS_PER_S = 10 // 每秒包含的 0.1 秒数

export const ROAM_SECONDS_STEP = 0.1 // 漫游时长秒数步进

/**
 * 将毫秒转换为按 0.1 秒取整的秒数。
 * @param ms 毫秒数
 */
export function roamSeconds(ms: number): number {
  return Math.round(ms / MS_PER_TENTH) / TENTHS_PER_S
}

/**
 * 将秒转换为毫秒；未输入时返回缺省值。
 * @param seconds 秒数
 * @param fallback 未输入时的缺省毫秒数
 */
export function roamMs(seconds: number | undefined, fallback: number): number {
  return seconds === undefined ? fallback : Math.round(seconds * MS_PER_S)
}

/**
 * 将秒转换为毫秒；未输入时返回 null。
 * @param seconds 秒数
 */
export function roamMsOrNull(seconds: number | undefined): number | null {
  return seconds === undefined ? null : Math.round(seconds * MS_PER_S)
}

/**
 * 将可空毫秒转换为秒；为 null 时返回 undefined。
 * @param ms 可空毫秒数
 */
export function roamSecondsOrUndefined(ms: number | null): number | undefined {
  return ms === null ? undefined : roamSeconds(ms)
}
