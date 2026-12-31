/** @fileoverview 从视点清单选择默认机位与部件点击取景的纯逻辑。 */
import type { TwinCamera, TwinFocusView, TwinPart } from './types'

/**
 * 选择默认启动机位，无可用视点时返回 null。
 * @param cameras 归一化后的视点列表
 */
export function defaultCameraOf(
  cameras: readonly TwinCamera[],
): TwinCamera | null {
  const picked = cameras.find((item) => item.isDefault) ?? cameras[0] ?? null
  return picked !== null && isUsablePose(picked) ? picked : null
}

/**
 * 判断相机位置与注视点是否构成有效姿态。
 * @param camera 待校验的机位姿态
 */
export function isUsablePose(
  camera: Pick<TwinFocusView, 'position' | 'target'>,
): boolean {
  const [px, py, pz] = camera.position
  const [tx, ty, tz] = camera.target
  return Math.hypot(px - tx, py - ty, pz - tz) > MIN_POSE_SPAN
}

const MIN_POSE_SPAN = 1e-6 // 机位与注视点的最小有效间距

/**
 * 按所选来源解析部件点击取景，目标不可用时返回 null。
 * @param part 归一化后的部件配置
 * @param cameras 归一化后的视点列表
 */
export function partFocusView(
  part: Pick<TwinPart, 'click'>,
  cameras: readonly TwinCamera[],
): TwinFocusView | null {
  if (part.click.viewSource === 'snapshot') {
    const view = part.click.view
    return view !== null && isUsablePose(view) ? view : null
  }
  const camera = cameras.find((item) => item.id === part.click.cameraId)
  if (camera === undefined || !isUsablePose(camera)) return null
  return { position: camera.position, target: camera.target, fov: camera.fov }
}
