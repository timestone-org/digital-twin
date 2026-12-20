/**
 * @fileoverview 几何点序列文本转换工具，提供数值格式化、点串解析以及折线路径文本生成。
 */

/** 二维坐标点序列类型。 */
export type Twin2dPointSeq = readonly (readonly [number, number])[]

const POINT_SEP = /[\s,]+/ // 坐标点文本分隔符
const POINT_DIGITS = 3 // 坐标数值保留小数位数

/**
 * 将数值按配置小数位数舍入并转为字符串。
 * @param value 原始数值
 */
export function twin2dNumText(value: number): string {
  const scale = 10 ** POINT_DIGITS
  return String(Math.round(value * scale) / scale)
}

/**
 * 将点序列格式化为逗号与空格分隔的文本。
 * @param points 点序列
 */
export function twin2dPointsText(points: Twin2dPointSeq): string {
  return points
    .map(([x, y]) => `${twin2dNumText(x)},${twin2dNumText(y)}`)
    .join(' ')
}

/**
 * 将文本解析为二维点序列，忽略非法值与未成对的尾数。
 * @param raw 原始文本
 */
export function twin2dParsePoints(raw: string): (readonly [number, number])[] {
  const flat: number[] = []
  for (const piece of raw.trim().split(POINT_SEP)) {
    const value = Number(piece)
    if (piece === '' || !Number.isFinite(value)) continue
    flat.push(value)
  }
  const points: (readonly [number, number])[] = []
  for (let at = 0; at + 1 < flat.length; at += 2) {
    const x = flat[at]
    const y = flat[at + 1]
    if (x === undefined || y === undefined) continue
    points.push([x, y])
  }
  return points
}

/**
 * 将点序列转换为折线路径字符串。
 * @param points 点序列
 */
export function twin2dPointsPath(points: Twin2dPointSeq): string {
  return points
    .map(
      ([x, y], order) =>
        `${order === 0 ? 'M' : 'L'} ${twin2dNumText(x)} ${twin2dNumText(y)}`,
    )
    .join(' ')
}
