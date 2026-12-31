<script setup lang="ts">
/** @fileoverview OPC UA 客户端证书的手动创建、下载与换证确认。 */
import { onDeactivated, ref } from 'vue'
import { DtButton, DtModal, DtPageState, DtTag } from '@dt/ui'
import { useClientCertificate } from '../scripts/useClientCertificate'

const open = ref(false)
const {
  certificate,
  loading,
  writing,
  error,
  validity,
  load,
  copyFingerprint,
  download,
  create,
  replace,
} = useClientCertificate(open)
onDeactivated(() => {
  open.value = false
})

/** 打开客户端证书管理弹窗。 */
function show(): void {
  open.value = true
}
defineExpose({ show })
</script>

<template>
  <DtButton
    variant="ghost"
    intent="neutral"
    size="sm"
    icon="shield"
    data-test="open-client-certificate"
    @click="show"
  >
    客户端证书
  </DtButton>

  <DtModal
    :model-value="open"
    :prevent-close="writing"
    title="OPC UA 客户端证书"
    description="同一采集器的加密数据源共用一张证书。下载文件不含私钥。"
    width="42rem"
    @update:model-value="open = $event"
  >
    <p
      v-if="writing"
      role="status"
      class="m-0 text-center text-sm text-text-secondary"
    >
      正在签发客户端证书…
    </p>
    <DtPageState
      :loading="loading"
      :error="error"
      :empty="certificate === null"
      empty-icon="shield"
      empty-title="尚未创建客户端证书"
      empty-hint="首次连接前，请手动创建并下载客户端证书，交给现场管理员添加信任。创建证书不会连接现场设备。"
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
              :disabled="writing"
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
        <p
          v-if="!certificate.can_replace"
          class="m-0 text-xs text-text-secondary"
        >
          此证书暂不支持在线更换，请联系部署管理员。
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
        :loading="loading && !writing"
        :disabled="writing"
        @click="load"
      >
        重新读取
      </DtButton>
      <DtButton
        v-if="certificate?.can_replace"
        variant="outline"
        intent="danger"
        :disabled="writing"
        :loading="writing"
        data-test="replace-client-certificate"
        @click="replace"
        >更换证书</DtButton
      >
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="writing"
        @click="open = false"
        >关闭</DtButton
      >
      <DtButton
        v-if="!certificate && !loading && !error"
        icon="plus"
        :disabled="writing"
        :loading="writing"
        data-test="create-client-certificate"
        @click="create"
        >创建客户端证书</DtButton
      >
      <DtButton
        v-if="certificate"
        icon="download"
        :disabled="writing"
        data-test="download-client-certificate"
        @click="download"
      >
        下载 DER 证书
      </DtButton>
    </template>
  </DtModal>
</template>
