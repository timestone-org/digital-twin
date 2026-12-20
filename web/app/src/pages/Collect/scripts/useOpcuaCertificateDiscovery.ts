/** @fileoverview 管理 OPC UA 服务端证书预览发现与端点校验。 */
import { onScopeDispose, ref, watch, type ComputedRef } from 'vue'

import type { CollectCertificateDiscovery } from '@dt/contracts'
import { discoverOpcuaCertificate } from '@/api/collect'
import { useRacedFetch } from '@/composables/useRacedFetch'

const DISCOVERY_DELAY_MS = 500 // 端点变更后触发证书发现的延迟毫秒数

/** 附带目标端点的服务端证书预览信息。 */
interface CertificatePreview extends CollectCertificateDiscovery {
  endpoint: string
}

/**
 * 自动发现有效端点的服务端证书并提供手动重试。
 * @param target 目标 OPC UA 端点地址引用
 */
export function useOpcuaCertificateDiscovery(
  target: ComputedRef<string | null>,
) {
  const preview = ref<CertificatePreview | null>(null)
  const error = ref<string | null>(null)
  const isLoading = ref(false)
  const revision = ref(0)

  const raced = useRacedFetch()

  /**
   * 发现并加载指定端点的服务端证书。
   * @param endpoint OPC UA 端点地址
   */
  function load(endpoint: string): Promise<void> {
    return raced.run((signal) => discoverOpcuaCertificate(endpoint, signal), {
      ok: (certificate) => {
        preview.value = { ...certificate, endpoint }
      },
      fail: (cause) => {
        error.value =
          cause instanceof Error ? cause.message : '读取服务端证书失败'
      },
      settled: () => {
        isLoading.value = false
      },
    })
  }

  const stopDiscovery = watch(
    [target, revision],
    ([endpoint], _, onCleanup) => {
      preview.value = null
      error.value = null
      isLoading.value = endpoint !== null
      if (endpoint === null) return
      const timer = setTimeout(() => {
        void load(endpoint)
      }, DISCOVERY_DELAY_MS)
      onCleanup(() => {
        clearTimeout(timer)
        raced.cancel()
      })
    },
  )
  onScopeDispose(stopDiscovery)

  /** 手动重新触发证书发现。 */
  function reload(): void {
    revision.value += 1
  }

  return { preview, error, isLoading, reload }
}

/**
 * 校验并规范化用于证书发现的 OPC UA 端点地址。
 * @param raw 原始端点地址文本
 */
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
