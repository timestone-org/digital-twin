<script setup lang="ts">
/** @fileoverview 加密连接前检查采集器身份，允许在表单内手动创建和下载证书。 */
import { DtButton, DtNotice } from '@dt/ui'
import type { useClientCertificateRequirement } from '../scripts/useClientCertificate'

defineProps<{ client: ReturnType<typeof useClientCertificateRequirement> }>()
</script>

<template>
  <section aria-label="客户端证书" data-test="client-certificate-requirement">
    <p
      v-if="client.loading"
      class="m-0 text-sm text-text-secondary"
      role="status"
    >
      {{ client.writing ? '正在创建客户端证书…' : '正在检查客户端证书…' }}
    </p>
    <DtNotice v-else-if="client.error" intent="warning">
      {{ client.error }}
      <DtButton size="sm" variant="ghost" @click="client.load"
        >重试读取</DtButton
      >
    </DtNotice>
    <DtNotice v-else-if="!client.certificate" intent="warning">
      <p class="m-0 mb-2">
        尚未创建客户端证书。启用加密连接前，请先创建证书，并将下载的 DER
        文件导入现场服务器的信任列表。
      </p>
      <DtButton icon="plus" size="sm" @click="client.create"
        >创建客户端证书</DtButton
      >
    </DtNotice>
    <DtNotice v-else-if="!client.ready" intent="warning">
      客户端证书{{ client.validity?.label }}，请核对系统时间。{{
        client.certificate.can_replace
          ? '如需更换，请打开采集页的「客户端证书」。'
          : '如需更换，请联系部署管理员。'
      }}
    </DtNotice>
    <div
      v-else
      class="rounded-lg border border-border-default bg-surface-sunken/40 px-3 py-2 text-sm"
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <span>客户端证书已就绪，请确认现场服务器已信任此证书。</span>
        <DtButton
          icon="download"
          size="sm"
          variant="outline"
          @click="client.download"
          >下载 DER 证书</DtButton
        >
      </div>
      <p class="mb-0 mt-1 break-all font-mono text-xs text-text-secondary">
        SHA-256 {{ client.certificate.sha256 }}
      </p>
    </div>
  </section>
</template>
