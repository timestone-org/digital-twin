/** @fileoverview 公式库接口封装，提供库公式的增删改、启停、恢复默认与引用查询。 */

import type {
  DatasetFormulaDef,
  DatasetFormulaDefWithUsages,
  DatasetFormulaParam,
  DatasetFormulaUsage,
} from '@dt/contracts'

import { PLATFORM_BASE_URL } from '@/config/app'

import { request, requestData, type RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

/**
 * 为请求选项补全平台服务地址。
 * @param options 原始请求选项
 */
function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 生成写操作的幂等请求头。
 * @param key 幂等键
 */
function idempotent(key: string): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/** 新建库公式的请求参数。 */
export interface DatasetFormulaCreateInput {
  code: string
  name: string
  category: string
  expression: string
  params: readonly DatasetFormulaParam[]
  description: string | null
}

/** 更新库公式的请求参数，缺省字段保持不变。 */
export interface DatasetFormulaPatchInput {
  name?: string | undefined
  category?: string | undefined
  expression?: string | undefined
  params?: readonly DatasetFormulaParam[] | undefined
  description?: string | null | undefined
  is_enabled?: boolean | undefined
}

/**
 * 获取全部库公式列表。
 * @param signal 请求取消信号
 */
export async function listDatasetFormulas(
  signal?: AbortSignal,
): Promise<DatasetFormulaDef[]> {
  return await requestData<DatasetFormulaDef[]>(
    '/formulas',
    onPlatform({ signal }),
  )
}

/**
 * 查询指定库公式的引用列表。
 * @param formulaId 库公式标识
 * @param signal 请求取消信号
 */
export async function listDatasetFormulaUsages(
  formulaId: string,
  signal?: AbortSignal,
): Promise<DatasetFormulaUsage[]> {
  return await requestData<DatasetFormulaUsage[]>(
    `/formulas/${formulaId}/usages`,
    onPlatform({ signal }),
  )
}

/**
 * 新建一条库公式。
 * @param input 库公式定义参数
 * @param key 幂等键
 */
export async function createDatasetFormula(
  input: DatasetFormulaCreateInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetFormulaDef> {
  return await requestData<DatasetFormulaDef>(
    '/formulas',
    onPlatform({ method: 'POST', body: input, headers: idempotent(key) }),
  )
}

/**
 * 更新指定库公式并返回受影响的引用列表。
 * @param formulaId 库公式标识
 * @param patch 需要更新的字段
 * @param key 幂等键
 */
export async function updateDatasetFormula(
  formulaId: string,
  patch: DatasetFormulaPatchInput,
  key: string = newIdempotencyKey(),
): Promise<DatasetFormulaDefWithUsages> {
  return await requestData<DatasetFormulaDefWithUsages>(
    `/formulas/${formulaId}`,
    onPlatform({ method: 'PATCH', body: patch, headers: idempotent(key) }),
  )
}

/**
 * 将预设库公式恢复为默认定义，保持启停状态不变。
 * @param formulaId 库公式标识
 * @param key 幂等键
 */
export async function restoreDatasetFormula(
  formulaId: string,
  key: string = newIdempotencyKey(),
): Promise<DatasetFormulaDef> {
  return await requestData<DatasetFormulaDef>(
    `/formulas/${formulaId}:restore`,
    onPlatform({ method: 'POST', headers: idempotent(key) }),
  )
}

/**
 * 删除未被使用的库公式。
 * @param formulaId 库公式标识
 * @param key 幂等键
 */
export async function deleteDatasetFormula(
  formulaId: string,
  key: string = newIdempotencyKey(),
): Promise<void> {
  await request<null>(
    `/formulas/${formulaId}`,
    onPlatform({ method: 'DELETE', headers: idempotent(key) }),
  )
}
