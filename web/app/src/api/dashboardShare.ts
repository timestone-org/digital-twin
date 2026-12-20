/**
 * @fileoverview 大屏发布管理与公开大屏读取接口封装。
 */
import type {
  DashboardPublication,
  PublicDashboardPayload,
} from '@dt/contracts'

import { requestData } from './client'
import { idempotent, onPlatform } from './dashboard'
import type {
  DashboardPublicationState,
  DashboardPublicationStateWire,
  DashboardPublicationWire,
  PublicDashboardWire,
} from './dashboardShareWire'
import {
  toPublication,
  toPublicationState,
  toPublicDashboard,
} from './dashboardShareWire'
import { newIdempotencyKey } from './idempotency'

export const DASHBOARD_NOT_PUBLISHED_CODE = 41016 // 公开令牌对应大屏未发布错误码

/**
 * 查询指定大屏当前的发布状态与公开令牌。
 * @param dashboardId 大屏标识
 * @param signal 请求取消信号
 */
export async function getDashboardPublication(
  dashboardId: string,
  signal?: AbortSignal,
): Promise<DashboardPublicationState> {
  const wire = await requestData<DashboardPublicationStateWire>(
    `/dashboards/${dashboardId}/publication`,
    onPlatform(signal === undefined ? {} : { signal }),
  )
  return toPublicationState(wire)
}

/**
 * 发布指定大屏并返回新的公开令牌。
 * @param dashboardId 大屏标识
 * @param key 幂等键
 */
export async function publishDashboard(
  dashboardId: string,
  key: string = newIdempotencyKey(),
): Promise<DashboardPublication> {
  const wire = await requestData<DashboardPublicationWire>(
    `/dashboards/${dashboardId}:publish`,
    onPlatform({ method: 'POST', headers: idempotent(key) }),
  )
  return toPublication(wire)
}

/**
 * 取消指定大屏的公开发布。
 * @param dashboardId 大屏标识
 * @param key 幂等键
 */
export async function unpublishDashboard(
  dashboardId: string,
  key: string = newIdempotencyKey(),
): Promise<DashboardPublication> {
  const wire = await requestData<DashboardPublicationWire>(
    `/dashboards/${dashboardId}:unpublish`,
    onPlatform({ method: 'POST', headers: idempotent(key) }),
  )
  return toPublication(wire)
}

/**
 * 通过公开令牌匿名获取已发布大屏视图数据。
 * @param publicToken 公开访问令牌
 * @param signal 请求取消信号
 */
export async function getPublicDashboard(
  publicToken: string,
  signal?: AbortSignal,
): Promise<PublicDashboardPayload> {
  const wire = await requestData<PublicDashboardWire>(
    `/public-dashboards/${publicToken}`,
    onPlatform(
      signal === undefined ? { anonymous: true } : { anonymous: true, signal },
    ),
  )
  return toPublicDashboard(wire)
}
