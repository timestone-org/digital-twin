/** @fileoverview 声明画布读写协议版本，供平台选择相应的工作流线形。 */
import { PLATFORM_BASE_URL } from '@/config/app'
import type { RequestOptions } from './client'

export const MODELING_CANVAS_HEADERS = { 'X-Modeling-Canvas': '1.1' }

/** 画布请求同时保留鉴权、幂等和取消配置。 */
export function onModelingCanvas(options: RequestOptions = {}): RequestOptions {
  return {
    ...options,
    baseUrl: PLATFORM_BASE_URL,
    headers: { ...options.headers, ...MODELING_CANVAS_HEADERS },
  }
}
