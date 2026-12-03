/** @fileoverview OPC UA 证书预览，端点变化或表单关闭时撤销旧请求。 */
import { ref, watch, type ComputedRef } from 'vue'

import type { CollectCertificateDiscovery } from '@dt/contracts'
import { discoverOpcuaCertificate } from '@/api/collect'

const DISCOVERY_DELAY_MS = 500

interface CertificatePreview extends CollectCertificateDiscovery {
  endpoint: string
}

/** 自动读取有效端点的证书，并提供手动重试。 */
export function useOpcuaCertificateDiscovery(
  target: ComputedRef<string | null>,
) {
  const preview = ref<CertificatePreview | null>(null)
  const error = ref<string | null>(null)
  const isLoading = ref(false)
  const revision = ref(0)

  async function load(endpoint: string, signal: AbortSignal): Promise<void> {
    try {
      const certificate = await discoverOpcuaCertificate(endpoint, signal)
      if (!signal.aborted) preview.value = { ...certificate, endpoint }
    } catch (cause) {
      if (!signal.aborted)
        error.value =
          cause instanceof Error ? cause.message : '读取服务端证书失败'
    } finally {
      if (!signal.aborted) isLoading.value = false
    }
  }

  watch([target, revision], ([endpoint], _, onCleanup) => {
    preview.value = null
    error.value = null
    isLoading.value = endpoint !== null
    if (endpoint === null) return
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void load(endpoint, controller.signal)
    }, DISCOVERY_DELAY_MS)
    onCleanup(() => {
      clearTimeout(timer)
      controller.abort()
    })
  })

  function reload(): void {
    revision.value += 1
  }

  return { preview, error, isLoading, reload }
}

/** 提交给采集器发现前收窄 Endpoint。 */
export function certificateDiscoveryTarget(raw: string): string | null {
  try {
    const endpoint = new URL(raw.trim())
    if (
      endpoint.protocol !== 'opc.tcp:' ||
      endpoint.hostname === '' ||
      endpoint.port === '' ||
      endpoint.port === '0' ||
      endpoint.username !== '' ||
      endpoint.password !== '' ||
      endpoint.search !== '' ||
      endpoint.hash !== ''
    )
      return null
    return raw.trim()
  } catch {
    return null
  }
}
