/** @fileoverview 管理供应商表单的连接测试状态与操作。 */
import { computed, onBeforeUnmount, ref, watch, type Ref } from 'vue'
import type { LlmProbeResult, LlmProvider } from '@dt/contracts'

import * as llm from '@/api/llmProviders'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import {
  DEFAULT_KIND,
  validateFunAsrUrl,
  type ProviderForm,
} from './providerForm'

/** 连接测试依赖的弹窗状态。 */
interface Dialog {
  readonly modelValue: boolean
  readonly provider: LlmProvider | null
}

/**
 * 判断当前表单改动是否需先保存再测试连接。
 * @param form 表单数据
 * @param provider 当前编辑的供应商
 */
function needsSave(form: ProviderForm, provider: LlmProvider | null): boolean {
  return (
    provider !== null &&
    (form.kind !== 'funasr' || provider.api_key_hint !== '') &&
    form.apiKey.trim() === '' &&
    form.baseUrl.trim() !== provider.base_url.trim()
  )
}

/**
 * 发起草稿连接探测前校验端点地址与必填密钥。
 * @param form 表单数据
 * @param provider 当前编辑的供应商
 */
function validateProbe(
  form: ProviderForm,
  provider: LlmProvider | null,
): string | null {
  const address = form.baseUrl.trim()
  const key = form.apiKey.trim()
  if (key === '' && provider?.base_url.trim() === address) return null
  if (form.kind === 'funasr') return validateFunAsrUrl(form.baseUrl)
  if (form.kind === DEFAULT_KIND || form.kind === 'mineru') {
    if (address === '') return '请填写端点地址'
    if (!/^https?:\/\/[^\s/]+/.test(address)) {
      return '端点地址须以 http:// 或 https:// 开头，并包含主机名。'
    }
    if (key === '') return '请填写 API 密钥'
  }
  return null
}

/**
 * 发起已保存供应商或草稿配置的连接探测请求。
 * @param form 表单数据
 * @param provider 当前编辑的供应商
 * @param signal 请求中止信号
 */
function requestProbe(
  { kind, baseUrl, apiKey }: ProviderForm,
  provider: LlmProvider | null,
  signal: AbortSignal,
): Promise<LlmProbeResult> {
  const address = baseUrl.trim()
  const key = apiKey.trim()
  if (key === '' && provider?.base_url.trim() === address) {
    return llm.probeProvider(provider.id, signal)
  }
  return llm.probeDraft(
    {
      ...(kind === DEFAULT_KIND ? {} : { kind }),
      base_url: address,
      ...(kind === 'funasr' && key === '' ? {} : { api_key: key }),
    },
    signal,
  )
}

/**
 * 创建供应商表单的连接测试状态管理器。
 * @param form 供应商表单状态
 * @param dialog 弹窗状态与当前编辑的供应商
 * @param error 错误提示状态
 */
export function useProviderProbe(
  form: Ref<ProviderForm>,
  dialog: Dialog,
  error: Ref<string | null>,
) {
  const probe = ref<LlmProbeResult | null>(null)
  const probing = ref(false)
  const request = useRacedFetch()
  const mustSave = computed(() => needsSave(form.value, dialog.provider))

  watch(
    () => [
      dialog.modelValue,
      dialog.provider?.id,
      form.value.kind,
      form.value.baseUrl,
      form.value.apiKey,
    ],
    () => {
      request.cancel()
      probing.value = false
      probe.value = null
    },
    { flush: 'sync' },
  )
  onBeforeUnmount(request.cancel)

  /** 执行当前供应商表单的连接测试。 */
  async function onProbe(): Promise<void> {
    if (mustSave.value) return
    const current = form.value
    error.value = validateProbe(current, dialog.provider)
    if (error.value !== null) return
    probing.value = true
    probe.value = null
    await request.run(
      (signal) => requestProbe(current, dialog.provider, signal),
      {
        ok: (result) => {
          probe.value = result
        },
        fail: (caught) => {
          error.value = describeError(caught)
        },
        settled: () => {
          probing.value = false
        },
      },
    )
  }

  return { probe, probing, mustSaveBeforeProbe: mustSave, onProbe }
}
