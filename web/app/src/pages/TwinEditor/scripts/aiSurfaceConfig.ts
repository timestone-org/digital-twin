/** @fileoverview AI 对三维孪生各配置节的按需读取、合并修改与问题诊断。 */
import {
  collectTwinConfigIssues,
  normalizeTwinConfig,
  type TwinConfig,
  type TwinOutlineFolder,
} from '@dt/twin-config'
import type { AssistantToolCall } from '@dt/contracts'

import type { SurfaceSnapshot } from '@/features/ai/surfaces'

import { pageItems } from './aiToolPage'

import type { TwinSurfaceDeps } from './aiSurfaceTypes'
import type { TwinEntityKind } from './types'

// 孪生配置工具名称列表
export const TWIN_CONFIG_TOOLS = [
  'twin.read_config',
  'twin.list_folders',
  'twin.list_entities',
  'twin.read_entity',
  'twin.patch_config',
  'twin.diagnose',
] as const

const TWIN_TOOL_SCHEMA_VERSION = 2 // 配置工具返回结构版本号
// 可按实体逐项读写的配置节列表
const ENTITY_SECTIONS = [
  'parts',
  'anchors',
  'cameras',
  'panels',
  'arrows',
  'flows',
] as const

/** 支持读写的孪生配置节名称。 */
type TwinConfigSection = 'model' | 'viewpoints' | 'roam' | TwinEntityKind

/**
 * 执行一条孪生配置工具，不属于本组时返回 null。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
export function runTwinConfigTool(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot | null {
  if (call.name === 'twin.read_config') return readConfig(deps, call)
  if (call.name === 'twin.list_folders') return listFolders(deps, call)
  if (call.name === 'twin.list_entities') return listEntities(deps, call)
  if (call.name === 'twin.read_entity') return readEntity(deps, call)
  if (call.name === 'twin.patch_config') return patchConfig(deps, call)
  if (call.name === 'twin.diagnose') return diagnose(deps)
  return null
}

/**
 * 获取当前已加载的孪生配置，未就绪时抛错。
 * @param deps 工作面依赖句柄
 */
function requireConfig(deps: TwinSurfaceDeps): TwinConfig {
  const config = deps.config()
  if (config === null) throw new Error('孪生配置还没读出来')
  return config
}

/**
 * 按配置节、实体或文件夹读取孪生配置。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function readConfig(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const config = requireConfig(deps)
  const section = sectionArg(call)
  const id = optionalText(call, 'id')
  const folderId = optionalText(call, 'folder_id')
  if (!isEntitySection(section)) {
    if (id !== undefined) throw new Error(`${section} 是单例配置，不接收 id`)
    if (folderId !== undefined)
      throw new Error(`${section} 是单例配置，不接收 folder_id`)
    return { section, config: singletonOf(config, section) }
  }
  const folders = foldersOf(config, section)
  if (id !== undefined) {
    if (folderId !== undefined) throw new Error('id 与 folder_id 不能同时使用')
    return {
      section,
      id,
      folder: folderOf(folders, id),
      config: entityOf(config, section, id),
    }
  }
  const selectedFolder = selectFolder(folders, section, folderId)
  const items =
    selectedFolder === null
      ? config[section]
      : config[section].filter((item) =>
          selectedFolder.itemIds.includes(item.id),
        )
  const page = pageItems(items, call)
  return {
    section,
    folder_count: folders.length,
    items: page.items.map((item) => ({
      id: item.id,
      name: item.name,
      folder: folderOf(folders, item.id),
    })),
    ...page.metadata,
  }
}

/**
 * 分页列出孪生配置中的大纲文件夹。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function listFolders(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const config = requireConfig(deps)
  const section = optionalText(call, 'section')
  if (section !== undefined && !isEntitySection(section))
    throw new Error('section 必须是实体节')
  const page = pageItems(
    config.folders.filter(
      (folder) => section === undefined || folder.kind === section,
    ),
    call,
  )
  return {
    schema_version: TWIN_TOOL_SCHEMA_VERSION,
    folders: page.items.map((folder) => ({
      ...folderIdentityOf(folder),
      item_count: folder.itemIds.length,
    })),
    ...page.metadata,
  }
}

/**
 * 按实体节和可选文件夹分页列出实体摘要。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function listEntities(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const config = requireConfig(deps)
  const section = entitySectionArg(call)
  const folders = foldersOf(config, section)
  const selectedFolder = selectFolder(folders, section, folderFilterArg(call))
  const items = config[section].filter(
    (item) =>
      selectedFolder === null || selectedFolder.itemIds.includes(item.id),
  )
  const page = pageItems(items, call)
  return {
    schema_version: TWIN_TOOL_SCHEMA_VERSION,
    section,
    applied_folder_id: selectedFolder?.id ?? null,
    items: page.items.map((item) => ({
      id: item.id,
      name: item.name,
      folder: folderIdentityFor(folders, item.id),
    })),
    ...page.metadata,
  }
}

/**
 * 读取单个实体的完整配置与所属文件夹信息。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function readEntity(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const config = requireConfig(deps)
  const section = entitySectionArg(call)
  const id = requiredText(call, 'id')
  const folders = foldersOf(config, section)
  return {
    schema_version: TWIN_TOOL_SCHEMA_VERSION,
    section,
    id,
    folder: folderIdentityFor(folders, id),
    config: entityOf(config, section, id),
  }
}

/**
 * 筛选属于指定实体节的文件夹列表。
 * @param config 归一化后的孪生配置
 * @param section 实体集合名
 */
function foldersOf(
  config: TwinConfig,
  section: TwinEntityKind,
): TwinOutlineFolder[] {
  return config.folders.filter((folder) => folder.kind === section)
}

/**
 * 在候选文件夹中查找指定标识，不存在时抛错。
 * @param folders 候选文件夹列表
 * @param section 实体集合名
 * @param folderId 目标文件夹标识
 */
function selectFolder(
  folders: readonly TwinOutlineFolder[],
  section: TwinEntityKind,
  folderId: string | undefined,
): TwinOutlineFolder | null {
  if (folderId === undefined) return null
  const folder = folders.find((item) => item.id === folderId)
  if (folder === undefined)
    throw new Error(
      `${section} 里找不到文件夹 ${folderId}；不限定文件夹（含根目录）时请省略 folder_id`,
    )
  return folder
}

/**
 * 提取文件夹的简化摘要。
 * @param folder 文件夹配置
 */
function folderBriefOf(folder: TwinOutlineFolder): {
  id: string
  name: string
} {
  return { id: folder.id, name: folder.name }
}

/**
 * 查找包含指定实体的文件夹简化摘要。
 * @param folders 候选文件夹列表
 * @param itemId 实体标识
 */
function folderOf(
  folders: readonly TwinOutlineFolder[],
  itemId: string,
): { id: string; name: string } | null {
  const folder = folders.find((item) => item.itemIds.includes(itemId))
  return folder === undefined ? null : folderBriefOf(folder)
}

/**
 * 提取包含所属配置节的文件夹标识信息。
 * @param folder 文件夹配置
 */
function folderIdentityOf(folder: TwinOutlineFolder): {
  section: TwinEntityKind
  folder_id: string
  name: string
} {
  return {
    section: folder.kind,
    folder_id: folder.id,
    name: folder.name,
  }
}

/**
 * 查找包含指定实体的文件夹标识信息。
 * @param folders 候选文件夹列表
 * @param itemId 实体标识
 */
function folderIdentityFor(
  folders: readonly TwinOutlineFolder[],
  itemId: string,
): ReturnType<typeof folderIdentityOf> | null {
  const folder = folders.find((item) => item.itemIds.includes(itemId))
  return folder === undefined ? null : folderIdentityOf(folder)
}

/**
 * 对指定配置节或实体应用局部修改并提交归一化结果。
 * @param deps 工作面依赖句柄
 * @param call 工具调用请求
 */
function patchConfig(
  deps: TwinSurfaceDeps,
  call: AssistantToolCall,
): SurfaceSnapshot {
  const config = requireConfig(deps)
  const section = sectionArg(call)
  const id = optionalText(call, 'id')
  const patch = recordArg(call, 'patch')
  if (Object.keys(patch).length === 0) throw new Error('patch 不能为空')
  if (Object.hasOwn(patch, 'id')) throw new Error('实体 id 不可修改')
  const current = targetOf(config, section, id)
  const merged = deepMerge(current, patch, 'patch')
  const next = normalizeTwinConfig(replaced(config, section, id, merged))
  const normalized = targetOf(next, section, id)
  const changed = JSON.stringify(normalized) !== JSON.stringify(current)
  if (changed) deps.patchConfig(next)
  return {
    ok: true,
    changed,
    section,
    ...(id ? { id } : {}),
    config: normalized,
  }
}

/**
 * 收集当前孪生配置的问题诊断结果。
 * @param deps 工作面依赖句柄
 */
function diagnose(deps: TwinSurfaceDeps): SurfaceSnapshot {
  const issues = collectTwinConfigIssues(requireConfig(deps))
  return { issue_count: issues.length, issues }
}

/**
 * 定位待读取或修改的目标配置对象。
 * @param config 归一化后的孪生配置
 * @param section 配置节名称
 * @param id 可选实体标识
 */
function targetOf(
  config: TwinConfig,
  section: TwinConfigSection,
  id: string | undefined,
): Record<string, unknown> {
  if (!isEntitySection(section)) {
    if (id !== undefined) throw new Error(`${section} 是单例配置，不接收 id`)
    return recordOf(singletonOf(config, section))
  }
  if (id === undefined) throw new Error(`${section} 修改时必须给实体 id`)
  return recordOf(entityOf(config, section, id))
}

/**
 * 获取指定单例配置节的值。
 * @param config 归一化后的孪生配置
 * @param section 单例配置节名称
 */
function singletonOf(
  config: TwinConfig,
  section: Exclude<TwinConfigSection, TwinEntityKind>,
): object {
  if (section === 'model') return config.model
  if (section === 'viewpoints') return config.viewpoints
  return config.roamTour
}

/**
 * 在指定实体节中查找实体配置，不存在时抛错。
 * @param config 归一化后的孪生配置
 * @param section 实体集合名
 * @param id 实体标识
 */
function entityOf(
  config: TwinConfig,
  section: TwinEntityKind,
  id: string,
): object {
  const found = config[section].find((item) => item.id === id)
  if (found === undefined) throw new Error(`${section} 里找不到 ${id}`)
  return found
}

/**
 * 构造替换目标配置节或实体后的新配置对象。
 * @param config 原孪生配置
 * @param section 配置节名称
 * @param id 可选实体标识
 * @param merged 合并后的目标对象
 */
function replaced(
  config: TwinConfig,
  section: TwinConfigSection,
  id: string | undefined,
  merged: Record<string, unknown>,
): unknown {
  if (!isEntitySection(section))
    return replaceSingleton(config, section, merged)
  if (id === undefined) throw new Error(`${section} 修改时必须给实体 id`)
  return {
    ...config,
    [section]: config[section].map((item) => (item.id === id ? merged : item)),
  }
}

/**
 * 构造替换单例配置节后的新配置对象。
 * @param config 原孪生配置
 * @param section 单例配置节名称
 * @param merged 合并后的目标对象
 */
function replaceSingleton(
  config: TwinConfig,
  section: Exclude<TwinConfigSection, TwinEntityKind>,
  merged: Record<string, unknown>,
): unknown {
  if (section === 'model') return { ...config, model: merged }
  if (section === 'viewpoints') return { ...config, viewpoints: merged }
  return { ...config, roamTour: merged }
}

const FORBIDDEN_PATCH_KEYS = new Set(['__proto__', 'prototype', 'constructor']) // 禁止修改的原型保留键名
// 允许按动态键增删改的配置路径集合
const DYNAMIC_RECORD_PATHS = new Set([
  'patch.effect.layerOverrides',
  'patch.segmentSettings',
])

/**
 * 合并允许动态键增删改的配置字典。
 * @param current 当前字典对象
 * @param patch 待应用的局部补丁
 * @param path 当前字段路径
 */
function mergeDynamicRecord(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_PATCH_KEYS.has(key))
      throw new Error(`${path}.${key} 不是可配置字段`)
    if (value === null) {
      delete next[key]
      continue
    }
    if (path === 'patch.effect.layerOverrides') {
      if (typeof value !== 'boolean')
        throw new Error(`${path}.${key} 必须是布尔值或 null`)
      next[key] = value
      continue
    }
    if (!isRecord(value)) throw new Error(`${path}.${key} 必须是对象或 null`)
    const before = Object.hasOwn(current, key) ? current[key] : undefined
    const base = isRecord(before) ? before : { segmentMs: null, pauseMs: null }
    next[key] = deepMerge(base, value, `${path}.${key}`)
  }
  return next
}

/**
 * 校验并递归合并配置对象补丁。
 * @param current 当前配置对象
 * @param patch 待应用的局部补丁
 * @param path 当前字段路径
 */
function deepMerge(
  current: Record<string, unknown>,
  patch: Record<string, unknown>,
  path: string,
): Record<string, unknown> {
  const next = { ...current }
  for (const [key, value] of Object.entries(patch)) {
    if (FORBIDDEN_PATCH_KEYS.has(key) || !Object.hasOwn(current, key))
      throw new Error(`${path}.${key} 不是可配置字段`)
    const childPath = `${path}.${key}`
    const before = current[key]
    if (DYNAMIC_RECORD_PATHS.has(childPath)) {
      if (!isRecord(value)) throw new Error(`${childPath} 必须是对象`)
      next[key] = mergeDynamicRecord(
        isRecord(before) ? before : {},
        value,
        childPath,
      )
      continue
    }
    next[key] =
      isRecord(before) && isRecord(value)
        ? deepMerge(before, value, childPath)
        : value
  }
  return next
}

/**
 * 解析并校验工具参数中的配置节名称。
 * @param call 工具调用请求
 */
function sectionArg(call: AssistantToolCall): TwinConfigSection {
  const value = call.arguments['section']
  if (
    value === 'model' ||
    value === 'viewpoints' ||
    value === 'roam' ||
    isEntitySection(value)
  )
    return value
  throw new Error(`${call.name} 的 section 无效`)
}

/**
 * 解析并校验工具参数中的实体配置节名称。
 * @param call 工具调用请求
 */
function entitySectionArg(call: AssistantToolCall): TwinEntityKind {
  const value = call.arguments['section']
  if (isEntitySection(value)) return value
  throw new Error(`${call.name} 的 section 必须是六类实体之一`)
}

/**
 * 判断给定值是否为受支持的实体配置节名称。
 * @param value 待判断的值
 */
function isEntitySection(value: unknown): value is TwinEntityKind {
  return ENTITY_SECTIONS.some((section) => section === value)
}

/**
 * 读取可选的非空文本参数。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function optionalText(
  call: AssistantToolCall,
  name: string,
): string | undefined {
  const value = call.arguments[name]
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value === '')
    throw new Error(`${call.name} 的 ${name} 必须是非空文本`)
  return value
}

/**
 * 读取可选的文件夹筛选标识，空值视为不筛选。
 * @param call 工具调用请求
 */
function folderFilterArg(call: AssistantToolCall): string | undefined {
  const value = call.arguments['folder_id']
  if (value === null || value === '') return undefined
  return optionalText(call, 'folder_id')
}

/**
 * 读取必填的非空文本参数，缺失时抛错。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function requiredText(call: AssistantToolCall, name: string): string {
  const value = optionalText(call, name)
  if (value === undefined) throw new Error(`${call.name} 少了参数 ${name}`)
  return value
}

/**
 * 读取必填的普通对象参数。
 * @param call 工具调用请求
 * @param name 参数名称
 */
function recordArg(
  call: AssistantToolCall,
  name: string,
): Record<string, unknown> {
  const value = call.arguments[name]
  if (!isRecord(value)) throw new Error(`${call.name} 的 ${name} 必须是对象`)
  return value
}

/**
 * 将对象转换为键值对记录。
 * @param value 源对象
 */
function recordOf(value: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value))
}

/**
 * 判断给定值是否为非数组普通对象。
 * @param value 待判断的值
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}
