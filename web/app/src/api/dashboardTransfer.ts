/** @fileoverview 大屏的复制、导出与导入接口封装。 */
import type {
  DashboardExportPayload,
  DashboardImportResult,
  DashboardPayload,
} from '@dt/contracts'

import { requestData } from './client'
import { idempotent, onPlatform } from './dashboard'
import type { DashboardImportWire } from './dashboardTransferWire'
import {
  fromExportPackage,
  parseExportPackage,
  toImportResult,
} from './dashboardTransferWire'
import type { DashboardWire } from './dashboardWire'
import { toDashboard } from './dashboardWire'
import { newIdempotencyKey } from './idempotency'

export const EXPORT_PAYLOAD_INVALID_CODE = 41013 // 导入包格式无效业务码

export const IMPORT_TARGET_MISMATCH_CODE = 41014 // 覆盖目标与项目不匹配业务码

/** 复制大屏的可选参数。 */
export interface DashboardDuplicateInput {
  /** 是否保留点位绑定与相关计算。 */
  includePointBindings?: boolean | undefined
  /** 副本名称，缺省由服务端生成。 */
  newName?: string | undefined
  /** 目标项目标识，缺省为源大屏所在项目。 */
  targetProjectId?: string | undefined
}

/**
 * 复制一张大屏。
 * @param dashboardId 源大屏标识
 * @param input 副本选项
 * @param key 幂等键
 */
export async function duplicateDashboard(
  dashboardId: string,
  input: DashboardDuplicateInput = {},
  key: string = newIdempotencyKey(),
): Promise<DashboardPayload> {
  const body: Record<string, unknown> = {}
  if (input.includePointBindings !== undefined) {
    body.include_point_bindings = input.includePointBindings
  }
  if (input.newName !== undefined) body.new_name = input.newName
  if (input.targetProjectId !== undefined) {
    body.target_project_id = input.targetProjectId
  }
  const wire = await requestData<DashboardWire>(
    `/dashboards/${dashboardId}:duplicate`,
    onPlatform({ method: 'POST', body, headers: idempotent(key) }),
  )
  return toDashboard(wire)
}

/**
 * 导出一张大屏的配置包。
 * @param dashboardId 大屏标识
 * @param input 导出选项
 */
export async function exportDashboard(
  dashboardId: string,
  input: { includePointBindings?: boolean } = {},
): Promise<DashboardExportPayload> {
  const body =
    input.includePointBindings === undefined
      ? undefined
      : { include_point_bindings: input.includePointBindings }
  const raw = await requestData<unknown>(
    `/dashboards/${dashboardId}:export`,
    onPlatform({ method: 'POST', ...(body === undefined ? {} : { body }) }),
  )
  return parseExportPackage(raw)
}

/** 导入大屏配置包的请求参数。 */
export interface DashboardImportInput {
  interactionNodeMap?: Record<string, string> | undefined
  includePointBindings?: boolean | undefined
  projectId: string
  payload: DashboardExportPayload
  /** 新建大屏时使用的名称。 */
  newName?: string | undefined
  /** 要覆盖的目标大屏标识。 */
  targetDashboardId?: string | undefined
}

/**
 * 导入一份大屏配置包并返回结果及告警清单。
 * @param input 目标项目、配置包与导入选项
 * @param key 幂等键
 */
export async function importDashboard(
  input: DashboardImportInput,
  key: string = newIdempotencyKey(),
): Promise<DashboardImportResult> {
  const body: Record<string, unknown> = {
    project_id: input.projectId,
    payload: fromExportPackage(input.payload),
    ...(input.interactionNodeMap &&
    Object.keys(input.interactionNodeMap).length > 0
      ? { interaction_node_map: input.interactionNodeMap }
      : {}),
  }
  if (input.includePointBindings !== undefined) {
    body.include_point_bindings = input.includePointBindings
  }
  if (input.newName !== undefined) body.new_name = input.newName
  if (input.targetDashboardId !== undefined) {
    body.target_dashboard_id = input.targetDashboardId
  }
  const wire = await requestData<DashboardImportWire>(
    '/dashboards:import',
    onPlatform({ method: 'POST', body, headers: idempotent(key) }),
  )
  return toImportResult(wire)
}
