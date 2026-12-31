<script setup lang="ts">
/** @fileoverview 设备码登录引导卡片，展示验证地址、用户码与剩余有效时间。 */
import { computed, onUnmounted, ref, watch } from 'vue'
import type { LlmDeviceLoginStart } from '@dt/contracts'
import { DtButton, DtSpinner } from '@dt/ui'

const props = defineProps<{ pending: LlmDeviceLoginStart }>()
defineEmits<{ cancel: [] }>()

const left = ref(0)
watch(
  () => props.pending.expires_in_s,
  (seconds) => {
    left.value = seconds
  },
  { immediate: true },
)
const timer = setInterval(() => {
  left.value = Math.max(left.value - 1, 0)
}, 1000)

onUnmounted(() => {
  clearInterval(timer)
})

const remaining = computed(() => {
  const minutes = Math.floor(left.value / 60)
  const seconds = `${left.value % 60}`.padStart(2, '0')
  return `${minutes}:${seconds}`
})
</script>

<template>
  <div class="device-code">
    <p class="device-code__step">
      1. 打开
      <a
        :href="pending.verification_uri"
        target="_blank"
        rel="noopener noreferrer"
      >
        {{ pending.verification_uri }}
      </a>
    </p>
    <p class="device-code__step">2. 登录后输入以下设备码</p>
    <p class="device-code__code">{{ pending.user_code }}</p>
    <div class="device-code__foot">
      <DtSpinner :size="14" label="等待授权确认" />
      <span>等待授权确认，剩余时间 {{ remaining }}</span>
      <DtButton variant="ghost" size="xs" @click="$emit('cancel')">
        取消
      </DtButton>
    </div>
  </div>
</template>

<style scoped lang="scss">
.device-code {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  padding: 0.875rem;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-md);
  background: var(--surface-sunken);
}

.device-code__step {
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.8125rem;
  line-height: 1.6;
  overflow-wrap: anywhere;
}

.device-code__code {
  margin: 0.25rem 0;
  color: var(--accent-on-surface);
  font-family: var(--font-mono);
  font-size: 1.75rem;
  font-weight: 600;
  letter-spacing: 0.18em;
}

.device-code__foot {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  color: var(--text-secondary);
  font-size: 0.75rem;
}
</style>
