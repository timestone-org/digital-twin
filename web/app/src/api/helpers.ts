/**
 * @fileoverview API 客户端模块共用的请求选项拼装、幂等键头、对象守卫、错误文本提取与分页查询类型。
 */
import { KNOWLEDGE_BASE_URL, PLATFORM_BASE_URL } from '@/config/app'
import type { RequestOptions } from './client'
import { newIdempotencyKey } from './idempotency'

/** 列表分页与排序查询参数。 */
export type PageQuery = {
  page?: number | undefined
  size?: number | undefined
  sort?: string | undefined
}

/**
 * 为请求补充平台服务基础地址。
 * @param options 原始请求选项
 */
export function onPlatform(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: PLATFORM_BASE_URL }
}

/**
 * 为请求补充知识库服务基础地址。
 * @param options 原始请求选项
 */
export function onKnowledge(options: RequestOptions = {}): RequestOptions {
  return { ...options, baseUrl: KNOWLEDGE_BASE_URL }
}

/**
 * 构造写操作所需的幂等键请求头。
 * @param key 幂等键，省略时自动生成新键
 */
export function idempotent(
  key: string = newIdempotencyKey(),
): Record<'Idempotency-Key', string> {
  return { 'Idempotency-Key': key }
}

/**
 * 判断值是否为非数组普通对象。
 * @param value 待检查的值
 */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * 将捕获的异常对象转换为可展示的错误文本。
 * @param caught 捕获的异常值
 */
export function describeError(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught)
}
