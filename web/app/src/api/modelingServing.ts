/** @fileoverview 使用当前账号读取部署签名并试算线上模型。 */
import type {
  OpenModelDetectRequest,
  OpenModelCalculate,
  OpenModelDetect,
  OpenModelPredict,
  OpenModelSignature,
} from '@dt/contracts'
import { PLATFORM_BASE_URL } from '@/config/app'
import { requestData } from './client'

/** 线上模型试算动作类型。 */
export type ModelingServingAction = 'predict' | 'detect' | 'calculate'

/**
 * 读取指定部署模型的输入输出签名。
 * @param code 部署编码
 * @param signal 请求中止信号
 */
export function getOpenModelSignature(
  code: string,
  signal?: AbortSignal,
): Promise<OpenModelSignature> {
  return requestData<OpenModelSignature>(
    `/open-models/${encodeURIComponent(code)}`,
    {
      baseUrl: PLATFORM_BASE_URL,
      signal,
    },
  )
}

/**
 * 调用指定部署模型执行试算。
 * @param code 部署编码
 * @param action 试算动作类型
 * @param rows 输入数据行集合
 * @param signal 请求中止信号
 */
export function callOpenModel(
  code: string,
  action: ModelingServingAction,
  rows: OpenModelDetectRequest['rows'],
  signal?: AbortSignal,
): Promise<OpenModelPredict | OpenModelDetect | OpenModelCalculate> {
  return requestData(`/open-models/${encodeURIComponent(code)}:${action}`, {
    baseUrl: PLATFORM_BASE_URL,
    method: 'POST',
    body: { rows },
    signal,
  })
}
