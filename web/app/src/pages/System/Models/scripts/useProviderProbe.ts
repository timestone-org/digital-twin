/** @fileoverview 供应商表单的连接测试与请求取消。 */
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

interface Dialog {
  readonly modelValue: boolean
  readonly provider: LlmProvider | null
}

function needsSave(form: ProviderForm, provider: LlmProvider | null): boolean {
  return (
    provider !== null &&
    (form.kind !== 'funasr' || provider.api_key_hint !== '') &&
    form.apiKey.trim() === '' &&
    form.baseUrl.trim() !== provider.base_url.trim()
  )
}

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

/** 连接测试仅显示当前端点和密钥对应的结果。 */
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

  async function onProbe(): Promise<void> {
    if (mustSave.value) return
    const current = form.value
    error.value =
      current.kind === 'funasr' ? validateFunAsrUrl(current.baseUrl) : null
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
