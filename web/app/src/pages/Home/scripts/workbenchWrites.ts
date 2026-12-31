/** @fileoverview 大屏创建、导入与导出包文件读取操作。 */
import type {
  ComputedBindingWarning,
  DashboardExportPayload,
  UnresolvedBinding,
} from '@dt/contracts'

import { TransportError } from '@/api/client'
import { createDashboard } from '@/api/dashboard'
import { instantiateDashboardTemplate } from '@/api/dashboardTemplates'
import { duplicateDashboard, importDashboard } from '@/api/dashboardTransfer'
import { parseExportPackage } from '@/api/dashboardTransferWire'
import { cockpitStarter } from './cockpitStarter'
import type { NewDashboardPayload } from './payloads'

/** 新建或导入大屏后的结果及未解析绑定信息。 */
export interface CreatedDashboard {
  id: string
  name: string
  /** 未能匹配的绑定项列表。 */
  unresolvedBindings: UnresolvedBinding[]
  computedBindingWarnings?: ComputedBindingWarning[] | undefined
}

/**
 * 基于现有大屏复制创建新大屏。
 * @param input 新建大屏参数
 */
async function copyExisting(
  input: NewDashboardPayload,
): Promise<CreatedDashboard> {
  const sourceId = input.sourceDashboardId
  if (sourceId === undefined) throw new Error('请选择复制来源')
  const copy = await duplicateDashboard(sourceId, {
    newName: input.name,
    targetProjectId: input.projectId,
    includePointBindings: input.includePointBindings ?? true,
  })
  return { id: copy.id, name: copy.name, unresolvedBindings: [] }
}

/**
 * 基于指定模板创建新大屏。
 * @param input 新建大屏参数
 */
async function fromTemplate(
  input: NewDashboardPayload,
): Promise<CreatedDashboard> {
  const templateId = input.templateId
  if (templateId === undefined) throw new Error('请选择模板')
  const made = await instantiateDashboardTemplate(templateId, {
    targetProjectId: input.projectId,
    name: input.name === '' ? undefined : input.name,
    ...(input.interactionNodeMap === undefined
      ? {}
      : { interactionNodeMap: input.interactionNodeMap }),
  })
  return {
    id: made.id,
    name: made.name,
    unresolvedBindings: made.unresolvedBindings,
    computedBindingWarnings: made.computedBindingWarnings,
  }
}

/**
 * 按起手方式创建新大屏。
 * @param input 新建大屏参数
 */
export async function createDashboardFrom(
  input: NewDashboardPayload,
): Promise<CreatedDashboard> {
  if (input.startMode === 'cockpit') {
    return importInto(input.projectId, cockpitStarter(input.name), {
      newName: input.name,
      targetDashboardId: null,
    })
  }
  if (input.startMode === 'copy') return copyExisting(input)
  if (input.startMode === 'template') return fromTemplate(input)
  const blank = await createDashboard({
    projectId: input.projectId,
    name: input.name,
    designWidth: input.designWidth,
    designHeight: input.designHeight,
  })
  return { id: blank.id, name: blank.name, unresolvedBindings: [] }
}

/** 导入大屏时的命名与覆盖选项。 */
export interface ImportChoice {
  interactionNodeMap?: Record<string, string> | undefined
  includePointBindings?: boolean | undefined
  /** 新建导入时使用的大屏名称。 */
  newName: string
  /** 覆盖导入时的目标大屏标识。 */
  targetDashboardId: string | null
}

/**
 * 将导出包导入指定项目。
 * @param projectId 目标项目标识
 * @param payload 大屏导出包内容
 * @param choice 导入选项
 */
export async function importInto(
  projectId: string,
  payload: DashboardExportPayload,
  choice: ImportChoice,
): Promise<CreatedDashboard> {
  const made = await importDashboard({
    projectId,
    payload,
    includePointBindings: choice.includePointBindings ?? false,
    ...(choice.interactionNodeMap === undefined
      ? {}
      : { interactionNodeMap: choice.interactionNodeMap }),
    ...(choice.targetDashboardId === null
      ? { newName: choice.newName }
      : { targetDashboardId: choice.targetDashboardId }),
  })
  return {
    id: made.id,
    name: made.name,
    unresolvedBindings: made.unresolvedBindings,
    computedBindingWarnings: made.computedBindingWarnings,
  }
}

/**
 * 读取并校验用户选择的大屏导出包文件。
 * @param file 用户选择的文件
 */
export async function readExportFile(
  file: File,
): Promise<DashboardExportPayload> {
  let raw: unknown
  try {
    raw = JSON.parse(await file.text())
  } catch {
    throw new TransportError(0, '导出包格式不对：不是合法的 JSON')
  }
  return parseExportPackage(raw)
}
