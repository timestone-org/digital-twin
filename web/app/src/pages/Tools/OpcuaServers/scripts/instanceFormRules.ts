/** @fileoverview OPC UA 实例表单字段校验规则与默认命名空间生成工具。 */
import type { OpcuaSecurityPolicy } from '@dt/contracts'

const NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_-]*$/ // 实例名称格式校验正则

/** 实例表单待校验字段。 */
export interface InstanceFormFields {
  name: string
  endpointPath: string
  namespaceUri: string
  policies: readonly OpcuaSecurityPolicy[]
}

/** 实例表单各字段的校验错误信息。 */
export interface InstanceFieldErrors {
  name?: string
  endpointPath?: string
  namespaceUri?: string
  policies?: string
}

/**
 * 校验实例名称并返回错误提示。
 * @param value 实例名称
 */
function nameProblem(value: string): string | undefined {
  const name = value.trim()
  if (name === '') return '请填写名称'
  if (name.length > 64) return '名称不能超过 64 个字符'
  if (!NAME_PATTERN.test(name))
    return '名称须以字母开头，只能含字母、数字、下划线与短横'
  return undefined
}

/**
 * 校验端点路径并返回错误提示。
 * @param value 端点路径
 */
function pathProblem(value: string): string | undefined {
  const path = value.trim()
  if (!path.startsWith('/')) return '端点路径须以 / 开头，如 /digitaltwin'
  if (path.length > 128) return '端点路径不能超过 128 个字符'
  return undefined
}

/**
 * 校验命名空间 URI 并返回错误提示。
 * @param value 命名空间 URI
 */
function namespaceProblem(value: string): string | undefined {
  const uri = value.trim()
  if (uri === '') return '请填写命名空间 URI'
  if (uri.length > 255) return '命名空间 URI 不能超过 255 个字符'
  return undefined
}

/**
 * 校验实例表单全部字段并返回错误映射，全部合规时返回空对象。
 * @param fields 表单字段值
 */
export function instanceFieldErrors(
  fields: InstanceFormFields,
): InstanceFieldErrors {
  const errors: InstanceFieldErrors = {}
  const name = nameProblem(fields.name)
  const endpointPath = pathProblem(fields.endpointPath)
  const namespaceUri = namespaceProblem(fields.namespaceUri)
  if (name !== undefined) errors.name = name
  if (endpointPath !== undefined) errors.endpointPath = endpointPath
  if (namespaceUri !== undefined) errors.namespaceUri = namespaceUri
  if (fields.policies.length === 0) errors.policies = '至少勾选一种安全策略'
  return errors
}

/**
 * 根据实例名称生成默认命名空间 URI。
 * @param name 实例名称
 */
export function defaultNamespaceUri(name: string): string {
  const trimmed = name.trim()
  return trimmed === '' ? '' : `urn:digitaltwin:${trimmed}`
}
