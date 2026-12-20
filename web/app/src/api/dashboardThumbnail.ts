/** @fileoverview 大屏缩略图读取、保存及保存事件订阅接口。 */
import type { DashboardThumbnail } from '@dt/contracts'

import { BizError, requestData } from './client'
import { onPlatform } from './dashboard'
import type { DashboardThumbnailWire } from './dashboardThumbnailWire'
import { toThumbnail } from './dashboardThumbnailWire'

export const THUMBNAIL_NOT_FOUND_CODE = 41017 // 大屏缩略图不存在错误码
export const THUMBNAIL_TOO_LARGE_CODE = 41018 // 大屏缩略图超出大小上限错误码

const savedListeners = new Set<(dashboardId: string) => void>()

/**
 * 订阅缩略图保存成功事件并返回取消订阅函数。
 * @param listener 保存成功回调函数
 */
export function onDashboardThumbnailSaved(
  listener: (dashboardId: string) => void,
): () => void {
  savedListeners.add(listener)
  return () => savedListeners.delete(listener)
}

/**
 * 读取指定大屏的缩略图，不存在时返回 null。
 * @param dashboardId 大屏标识
 * @param signal 请求取消信号
 */
export async function getDashboardThumbnail(
  dashboardId: string,
  signal?: AbortSignal,
): Promise<DashboardThumbnail | null> {
  try {
    const wire = await requestData<DashboardThumbnailWire>(
      `/dashboards/${dashboardId}/thumbnail`,
      onPlatform({ signal, timeoutMs: 60_000 }),
    )
    return toThumbnail(wire)
  } catch (error) {
    if (error instanceof BizError && error.status === 404) return null
    throw error
  }
}

/**
 * 保存并覆盖指定大屏的缩略图数据。
 * @param dashboardId 大屏标识
 * @param dataUrl 缩略图数据地址
 */
export async function saveDashboardThumbnail(
  dashboardId: string,
  dataUrl: string,
): Promise<DashboardThumbnail> {
  const wire = await requestData<DashboardThumbnailWire>(
    `/dashboards/${dashboardId}/thumbnail`,
    onPlatform({ method: 'PUT', body: { data: dataUrl } }),
  )
  for (const listener of savedListeners) listener(dashboardId)
  return toThumbnail(wire)
}
