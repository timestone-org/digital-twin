<script setup lang="ts">
/** @fileoverview 订阅账号登录状态面板，支持设备码登录、切换账号与退出登录。 */
import { onMounted } from 'vue'
import { DtButton, DtNotice, useConfirm, useToast } from '@dt/ui'

import { formatDateTime } from '@/utils/datetime'
import DeviceCodeCard from './DeviceCodeCard.vue'
import { useCodexLogin } from '../scripts/useCodexLogin'

const props = defineProps<{
  /** 供应商标识。 */
  providerRef: string
}>()

const emit = defineEmits<{ changed: [] }>()

const confirm = useConfirm()
const toast = useToast()
const login = useCodexLogin(
  () => props.providerRef,
  () => emit('changed'),
)

/** 确认并退出当前模型订阅账号。 */
async function signOut(): Promise<void> {
  const ok = await confirm.ask({
    title: '退出模型账号',
    message:
      '当前部署中的所有用户共享该模型账号。退出后，依赖此账号的助手将暂时无法使用，' +
      '直至重新登录。已保存的会话记录不受影响。',
    confirmText: '退出登录',
    danger: true,
  })
  if (!ok) return
  await login.signOut()
  if (login.error.value === '') toast.success('已退出订阅账号')
  emit('changed')
}

onMounted(() => void login.refresh())
</script>

<template>
  <section class="flex flex-col gap-3">
    <p class="m-0 text-2xs leading-relaxed text-text-secondary">
      使用当前订阅账号为助手提供模型服务。
      该接入方式使用非公开接口，请确认账号权限和订阅条款允许此用途。
    </p>

    <DtNotice v-if="login.error.value" intent="danger">
      {{ login.error.value }}
    </DtNotice>

    <dl v-if="login.status.value?.is_connected" class="codex-facts">
      <dt>账号</dt>
      <dd>{{ login.status.value.account_label ?? '—' }}</dd>
      <dt>订阅方案</dt>
      <dd>{{ login.status.value.plan_label ?? '—' }}</dd>
      <dt>令牌到期</dt>
      <dd>{{ formatDateTime(login.status.value.expires_at) }}</dd>
      <dt>最近续期</dt>
      <dd>{{ formatDateTime(login.status.value.last_refresh_at) }}</dd>
    </dl>

    <DtNotice v-if="login.status.value?.last_error" intent="warning">
      上次续期失败。{{ login.status.value.last_error }}。请重新登录。
    </DtNotice>

    <DeviceCodeCard
      v-if="login.pending.value"
      :pending="login.pending.value"
      @cancel="login.cancel"
    />

    <div class="flex gap-2">
      <DtButton
        size="sm"
        :disabled="login.isBusy.value || login.pending.value !== null"
        @click="() => void login.begin()"
      >
        {{ login.status.value?.is_connected ? '切换账号' : '登录账号' }}
      </DtButton>
      <DtButton
        v-if="login.status.value?.is_connected"
        variant="ghost"
        intent="neutral"
        size="sm"
        :disabled="login.isBusy.value"
        @click="() => void signOut()"
      >
        退出登录
      </DtButton>
    </div>
  </section>
</template>

<style scoped lang="scss">
.codex-facts {
  display: grid;
  grid-template-columns: 6rem 1fr;
  gap: 0.25rem 1rem;
  margin: 0;
  font-size: 0.875rem;

  dt {
    color: var(--text-secondary);
  }

  dd {
    margin: 0;
    color: var(--text-primary);
  }
}
</style>
