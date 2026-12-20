/** @fileoverview 多选批量配置的纯逻辑，负责同类型判定、按类型统计、可见字段交集与混合值计算。 */
import type {
  ConfigField,
  DashboardNodePayload,
  ModuleManifest,
} from '@dt/contracts'
import { configDefaults, readRecord } from '@dt/modules'
import { resolveModuleConfig, type GetModuleManifest } from '@dt/runtime'

import {
  formGroups,
  isFieldVisible,
  usesJsonConfigInput,
  type ConfigFormRoot,
  type ConfigGroup,
} from './configForm'

/** 已选清单里同一模块类型的一组节点。 */
export interface ModuleTypeGroup {
  moduleType: string
  /** 清单里的显示名，缺失时退回模块类型标识。 */
  displayName: string
  count: number
  ids: readonly string[]
}

/** 批量表单中单个字段的状态及主选中节点的有效值。 */
export interface BatchFieldState {
  field: ConfigField
  value: unknown
  isMixed: boolean
  children?: readonly BatchConfigGroup[]
}

/** 批量表单的分组定义。 */
export interface BatchConfigGroup {
  title: string
  fields: readonly BatchFieldState[]
}

/**
 * 判断选中节点是否全为同一模块类型（空集返回 false）。
 * @param nodes 选中的节点列表
 */
export function isUniformType(nodes: readonly DashboardNodePayload[]): boolean {
  if (nodes.length === 0) return false
  return new Set(nodes.map((node) => node.moduleType)).size === 1
}

/**
 * 按模块类型统计选中集，序按首次出现。
 * @param nodes 选中的节点
 * @param getManifest 注入式清单解析器
 */
export function moduleTypeGroups(
  nodes: readonly DashboardNodePayload[],
  getManifest: GetModuleManifest,
): ModuleTypeGroup[] {
  const byType = new Map<string, string[]>()
  for (const node of nodes) {
    const bucket = byType.get(node.moduleType)
    if (bucket === undefined) byType.set(node.moduleType, [node.id])
    else bucket.push(node.id)
  }
  return [...byType.entries()].map(([moduleType, ids]) => ({
    moduleType,
    displayName: getManifest(moduleType)?.displayName ?? moduleType,
    count: ids.length,
    ids,
  }))
}

/**
 * 计算给定配置下可见的字段键集合。
 * @param schema 字段声明列表
 * @param config 已补全缺省的配置
 */
function visibleKeys(
  schema: readonly ConfigField[],
  config: Record<string, unknown>,
): Set<string> {
  return new Set(
    schema
      .filter((field) => isFieldVisible(field, config, schema))
      .map((field) => field.key),
  )
}

/**
 * 计算在每个选中节点上均可见的字段键集合。
 * @param nodes 选中的同类型节点
 * @param manifest 该类型的模块清单
 * @param schema 模块配置字段列表
 */
function sharedVisibleKeys(
  nodes: readonly DashboardNodePayload[],
  manifest: ModuleManifest | undefined,
  schema: readonly ConfigField[],
): Set<string> {
  return nodes
    .map((node) =>
      visibleKeys(schema, resolveModuleConfig(manifest, node.configJson)),
    )
    .reduce((kept, keys) => new Set([...kept].filter((key) => keys.has(key))))
}

/**
 * 计算批量表单的可见字段分组交集，并排除子编辑器跳转字段。
 * @param nodes 选中的同类型节点
 * @param manifest 该类型的模块清单
 */
export function intersectFormGroups(
  nodes: readonly DashboardNodePayload[],
  manifest: ModuleManifest | undefined,
): ConfigGroup[] {
  const first = nodes[0]
  const schema = manifest?.configSchema ?? []
  if (first === undefined || schema.length === 0) return []
  const shared = sharedVisibleKeys(nodes, manifest, schema)
  const subEditorKey = manifest?.subEditor?.configKey
  return formGroups(schema, resolveModuleConfig(manifest, first.configJson))
    .map((group) => ({
      title: group.title,
      fields: group.fields.filter(
        (field) => shared.has(field.key) && field.key !== subEditorKey,
      ),
    }))
    .filter((group) => group.fields.length > 0)
}

/** 批量字段计算所需的配置上下文。 */
interface BatchValues {
  configs: readonly Record<string, unknown>[]
  primary: Record<string, unknown>
  root: ConfigFormRoot
}

/**
 * 计算单个字段的混合状态及可编辑子字段分组。
 * @param field 字段声明
 * @param values 各节点与主选中节点的配置上下文
 * @param depth 当前嵌套深度
 */
function fieldState(
  field: ConfigField,
  values: BatchValues,
  depth: number,
): BatchFieldState {
  const value = values.primary[field.key]
  const mark = JSON.stringify(value)
  const isMixed = values.configs.some(
    (config) => JSON.stringify(config[field.key]) !== mark,
  )
  const result = { field, value, isMixed }
  const fields = field.fields
  if (
    field.type !== 'object' ||
    !fields?.length ||
    usesJsonConfigInput(field, depth)
  )
    return result
  const defaults = configDefaults(fields)
  /**
   * 读取父对象中当前字段补全缺省后的子对象。
   * @param parent 父级配置对象
   */
  const record = (parent: Record<string, unknown>) => ({
    ...defaults,
    ...readRecord(parent[field.key]),
  })
  const nested = {
    configs: values.configs.map(record),
    primary: record(values.primary),
    root: values.root,
  }
  const children = formGroups(fields, nested.primary, values.root)
    .map((group) => ({
      title: group.title,
      fields: group.fields
        .filter((sub) =>
          nested.configs.every((config, index) =>
            isFieldVisible(sub, config, fields, {
              schema: values.root.schema,
              configs: values.root.configs.slice(index, index + 1),
            }),
          ),
        )
        .map((sub) => fieldState(sub, nested, depth + 1)),
    }))
    .filter((group) => group.fields.length > 0)
  return { ...result, children }
}

/**
 * 逐字段计算选中节点间的混合状态及主选中节点的有效值。
 * @param nodes 选中的同类型节点
 * @param primary 主选中节点
 * @param manifest 该类型的模块清单
 * @param fields 参与批量的字段列表
 */
export function batchFieldStates(
  nodes: readonly DashboardNodePayload[],
  primary: DashboardNodePayload | null,
  manifest: ModuleManifest | undefined,
  fields: readonly ConfigField[],
): BatchFieldState[] {
  const resolvedAll = nodes.map((node) =>
    resolveModuleConfig(manifest, node.configJson),
  )
  const base =
    primary === null
      ? (resolvedAll[0] ?? {})
      : resolveModuleConfig(manifest, primary.configJson)
  const root = { configs: resolvedAll, schema: manifest?.configSchema ?? [] }
  return fields.map((field) =>
    fieldState(field, { configs: resolvedAll, primary: base, root }, 0),
  )
}

/**
 * 生成包含可见交集与混合状态的完整批量表单分组模型。
 * @param nodes 选中的同类型节点
 * @param primary 主选中节点
 * @param manifest 该类型的模块清单
 */
export function batchConfigGroups(
  nodes: readonly DashboardNodePayload[],
  primary: DashboardNodePayload | null,
  manifest: ModuleManifest | undefined,
): BatchConfigGroup[] {
  return intersectFormGroups(nodes, manifest).map((group) => ({
    title: group.title,
    fields: batchFieldStates(nodes, primary, manifest, group.fields),
  }))
}
