/** @fileoverview 管理采集器客户端证书的读取、创建、更换与导出。 */
import { computed, onScopeDispose, ref, proxyRefs, watch, type Ref } from 'vue'
import type { CollectClientCertificate } from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import {
  createOpcuaClientCertificate,
  readOpcuaClientCertificate,
  replaceOpcuaClientCertificate,
} from '@/api/collect'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { copyText } from '@/utils/clipboard'
import { formatDateTime } from '@/utils/datetime'
import { downloadBytes } from '@/utils/downloadJson'

/** 客户端证书请求操作类型。 */
type Action = 'read' | 'create' | { replace: string }

/**
 * 计算证书有效期状态与展示文本。
 * @param current 当前客户端证书
 */
function validityOf(current: CollectClientCertificate | null) {
  if (!current) return null
  const now = Date.now()
  const start = formatDateTime(current.not_valid_before)
  const end = formatDateTime(current.not_valid_after)
  const pending = now < Date.parse(current.not_valid_before)
  const expired = now > Date.parse(current.not_valid_after)
  return {
    period: `${start} 至 ${end}`,
    isValid: !pending && !expired,
    label: pending ? '尚未生效' : expired ? '已过期' : '有效期内',
  }
}

/**
 * 提供证书指纹复制与公钥导出操作。
 * @param certificate 当前客户端证书引用
 */
function usePublicCertificate(
  certificate: Ref<CollectClientCertificate | null>,
) {
  const toast = useToast()
  /** 复制当前证书的 SHA-256 指纹。 */
  async function copyFingerprint(): Promise<void> {
    const current = certificate.value
    if (!current) return
    const copied = await copyText(current.sha256)
    if (current !== certificate.value) return
    if (copied) toast.success('已复制 SHA-256 指纹')
    else toast.error('复制失败，请选中指纹后手动复制')
  }

  /** 下载当前预览对应的公钥证书文件。 */
  function download(): void {
    const current = certificate.value
    if (!current) return
    try {
      const bytes = Uint8Array.from(atob(current.certificate_der), (char) =>
        char.charCodeAt(0),
      )
      downloadBytes(
        new Blob([bytes], { type: 'application/pkix-cert' }),
        `opcua-client-${current.sha256.slice(0, 12)}.der`,
      )
    } catch {
      toast.error('下载失败，请重新读取证书后再试')
    }
  }

  return { copyFingerprint, download }
}

/** 创建客户端证书状态与请求控制容器。 */
function certificateState() {
  const certificate = ref<CollectClientCertificate | null>(null)
  const loading = ref(false)
  const writing = ref(false)
  const error = ref('')
  const validity = computed(() => validityOf(certificate.value))
  const race = useRacedFetch()
  /** 取消在途请求并重置证书状态。 */
  function reset(): void {
    race.cancel()
    certificate.value = null
    loading.value = false
    writing.value = false
    error.value = ''
  }
  onScopeDispose(reset)

  return { certificate, loading, writing, error, validity, race, reset }
}

/**
 * 按操作类型发起客户端证书接口请求。
 * @param action 证书操作类型
 * @param signal 取消信号
 */
function requestCertificate(action: Action, signal: AbortSignal) {
  if (action === 'read') return readOpcuaClientCertificate(signal)
  if (action === 'create') return createOpcuaClientCertificate(signal)
  return replaceOpcuaClientCertificate(action.replace, signal)
}

/**
 * 封装带状态更新与提示的证书请求执行器。
 * @param state 证书状态容器
 */
function useCertificateRequest(state: ReturnType<typeof certificateState>) {
  const { certificate, loading, writing, error, race } = state
  const toast = useToast()
  return (action: Action): void => {
    if (writing.value) return
    loading.value = true
    writing.value = action !== 'read'
    certificate.value = null
    error.value = ''
    void race.run((signal) => requestCertificate(action, signal), {
      ok: (result) => {
        certificate.value = result
        if (action === 'create')
          toast.success('客户端证书已创建，请下载并交给现场管理员')
        if (typeof action === 'object')
          toast.success('客户端证书已更换，请让现场服务器重新信任')
      },
      fail: (caught) => {
        error.value =
          describeError(caught) +
          (action === 'read' ? '' : '。请重新读取证书，核对当前指纹。')
      },
      settled: () => {
        loading.value = false
        writing.value = false
      },
    })
  }
}

/**
 * 查看或管理客户端证书。
 * @param visible 当前入口是否可见
 */
export function useClientCertificate(visible: Readonly<Ref<boolean>>) {
  const confirm = useConfirm()
  const state = certificateState()
  const { certificate, loading, writing, error, validity, reset } = state
  const run = useCertificateRequest(state)
  watch(
    visible,
    (active) => {
      if (writing.value) return
      if (active) load()
      else reset()
    },
    { immediate: true },
  )

  /** 读取当前客户端证书。 */
  function load(): void {
    run('read')
  }
  /** 创建新的客户端证书。 */
  function create(): void {
    if (!loading.value && !error.value && !certificate.value) run('create')
  }

  /** 经用户确认后更换客户端证书。 */
  async function replace(): Promise<void> {
    const current = certificate.value
    if (!current?.can_replace || loading.value) return
    const accepted = await confirm.ask({
      title: '确认更换客户端证书？',
      message: `当前指纹为 ${current.sha256.slice(0, 12)}…。更换后将生成新的证书和私钥，影响这台采集器的所有 OPC UA 加密数据源。现有连接不会主动断开。下次连接前，请让每台现场服务器重新信任新证书，否则连接会被拒绝。`,
      confirmText: '确认更换',
      cancelText: '取消',
      danger: true,
    })
    if (accepted && certificate.value === current)
      run({ replace: current.sha256 })
  }

  return {
    certificate,
    loading,
    writing,
    error,
    validity,
    load,
    ...usePublicCertificate(certificate),
    create,
    replace,
  }
}

/**
 * 为加密配置表单提供客户端证书就绪状态与操作。
 * @param visible 是否显示加密配置
 */
export function useClientCertificateRequirement(
  visible: Readonly<Ref<boolean>>,
) {
  const {
    certificate,
    loading,
    writing,
    error,
    validity,
    load,
    create,
    download,
  } = useClientCertificate(visible)
  const ready = computed(
    () => validity.value?.isValid === true && !loading.value && !error.value,
  )
  return proxyRefs({
    certificate,
    loading,
    writing,
    error,
    validity,
    ready,
    load,
    create,
    download,
  })
}
