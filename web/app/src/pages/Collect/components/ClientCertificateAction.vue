<script setup lang="ts">
/** @fileoverview OPC UA 采集器客户端证书的只读入口。 */
import { computed, onDeactivated, onScopeDispose, ref, watch } from 'vue'
import type { CollectClientCertificate } from '@dt/contracts'
import { DtButton, DtModal, DtPageState, DtTag, useToast } from '@dt/ui'

import { readOpcuaClientCertificate } from '@/api/collect'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { copyText } from '@/utils/clipboard'
import { formatDateTime } from '@/utils/datetime'
import { downloadBytes } from '@/utils/downloadJson'

const toast = useToast()
const open = ref(false)
const certificate = ref<CollectClientCertificate | null>(null)
const loading = ref(false)
const error = ref('')
const race = useRacedFetch()
const validity = computed(() => {
  const current = certificate.value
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
})

async function copyFingerprint(): Promise<void> {
  const current = certificate.value
  if (!current) return
  const copied = await copyText(current.sha256)
  if (current !== certificate.value) return
  if (copied) toast.success('已复制 SHA-256 指纹')
  else toast.error('复制失败，请选中指纹后手动复制')
}

/** 下载预览对应的同一张公钥证书，避免换证时导出不同的文件。 */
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

function load(): void {
  loading.value = true
  certificate.value = null
  error.value = ''
  void race.run(readOpcuaClientCertificate, {
    ok: (result) => {
      certificate.value = result
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

watch(open, (visible) => {
  if (visible) load()
  else {
    race.cancel()
    certificate.value = null
  }
})
onDeactivated(() => {
  open.value = false
})
onScopeDispose(race.cancel)
</script>

<template>
  <DtButton
    variant="ghost"
    intent="neutral"
    size="sm"
    icon="shield"
    data-test="open-client-certificate"
    @click="open = true"
  >
    客户端证书
  </DtButton>

  <DtModal
    v-model="open"
    title="OPC UA 客户端证书"
    description="同一采集器的加密数据源共用一张证书。下载文件不含私钥。"
    width="42rem"
  >
    <DtPageState
      :loading="loading"
      :error="error"
      :empty="certificate === null"
      empty-icon="shield"
      empty-title="尚未生成客户端证书"
      empty-hint="核对服务端指纹，点击「确认证书并保存」并启用数据源。首次发起加密连接后，回到这里点击「重新读取」。"
      @retry="load"
    >
      <div v-if="certificate && validity" class="flex min-w-0 flex-col gap-4">
        <dl
          class="m-0 grid grid-cols-[6rem_minmax(0,1fr)] items-baseline gap-x-3 gap-y-3 text-sm"
        >
          <dt class="text-text-secondary">证书主体</dt>
          <dd class="m-0 break-words">{{ certificate.subject }}</dd>
          <dt class="text-text-secondary">签发者</dt>
          <dd class="m-0 break-words">{{ certificate.issuer }}</dd>
          <dt class="text-text-secondary">应用 URI</dt>
          <dd class="m-0 break-all font-mono text-xs">
            {{ certificate.application_uri }}
          </dd>
          <dt class="text-text-secondary">有效期</dt>
          <dd class="m-0 flex flex-wrap items-center gap-2">
            <span>{{ validity.period }}</span>
            <DtTag :intent="validity.isValid ? 'success' : 'warning'">
              {{ validity.label }}
            </DtTag>
          </dd>
        </dl>

        <section
          class="rounded-lg border border-border-default bg-surface-base px-4 py-3"
        >
          <div class="mb-2 flex items-center justify-between gap-3">
            <h3 class="m-0 text-sm font-medium">SHA-256 指纹</h3>
            <DtButton
              icon="copy"
              size="sm"
              variant="outline"
              intent="neutral"
              @click="copyFingerprint"
            >
              复制指纹
            </DtButton>
          </div>
          <code
            class="block select-all break-all font-mono text-sm leading-relaxed"
            data-test="client-certificate-fingerprint"
            >{{ certificate.sha256 }}</code
          >
        </section>

        <p class="m-0 text-sm leading-relaxed text-text-secondary">
          <template v-if="validity.isValid">
            将 DER 文件导入现场服务器的受信任客户端列表，核对指纹后确认信任。
          </template>
          <template v-else>
            证书{{
              validity.label
            }}，请先核对有效期与现场时间，再配置服务器信任。
          </template>
        </p>
      </div>
    </DtPageState>
    <template #footer>
      <DtButton
        v-if="!error"
        class="mr-auto"
        variant="ghost"
        intent="neutral"
        icon="refresh-cw"
        :loading="loading"
        @click="load"
      >
        重新读取
      </DtButton>
      <DtButton variant="ghost" intent="neutral" @click="open = false"
        >关闭</DtButton
      >
      <DtButton
        v-if="certificate"
        icon="download"
        data-test="download-client-certificate"
        @click="download"
      >
        下载 DER 证书
      </DtButton>
    </template>
  </DtModal>
</template>
