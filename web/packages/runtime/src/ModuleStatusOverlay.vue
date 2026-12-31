<script setup lang="ts">
/**
 * @fileoverview 模块运行状态浮层，按状态展示加载、空态、未绑定、错误遮罩或陈旧数据角标。
 */
import type { ModuleStatus } from '@dt/contracts'
import { DtSpinner } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{
  status: ModuleStatus
  /** 状态附加说明文本。 */
  message: string
}>()

// 各状态对应的用户提示文案
const LABELS: Record<ModuleStatus, string> = {
  loading: '加载中',
  connected: '',
  stale: '数据可能过期',
  empty: '暂无数据',
  unbound: '未绑定数据来源',
  error: '取数失败',
}

const isSilent = computed(() => props.status === 'connected')
const isStale = computed(() => props.status === 'stale')
const isCover = computed(() => !isSilent.value && !isStale.value)
const label = computed(() => LABELS[props.status])
</script>

<template>
  <div
    v-if="isCover"
    class="dt-module-status dt-module-status--cover"
    role="status"
  >
    <DtSpinner v-if="status === 'loading'" :size="18" />
    <span class="dt-module-status__label">{{ label }}</span>
    <span v-if="message" class="dt-module-status__message">{{ message }}</span>
  </div>
  <template v-else-if="isStale">
    <i class="dt-module-status__veil" aria-hidden="true" />
    <span class="dt-module-status dt-module-status--badge" role="status">
      {{ label }}
    </span>
  </template>
</template>

<style scoped lang="scss">
.dt-module-status {
  position: absolute;
  display: flex;
  align-items: center;
  color: var(--text-secondary);
  font-size: 12px;
  gap: 6px;
  pointer-events: none;
}

.dt-module-status--cover {
  inset: 0;
  flex-direction: column;
  justify-content: center;
  padding: 8px;
  background: color-mix(in srgb, var(--surface-panel) 88%, transparent);
  text-align: center;
}

.dt-module-status__veil {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--surface-base) 34%, transparent);
  pointer-events: none;
}

.dt-module-status--badge {
  top: 4px;
  right: 4px;
  max-width: calc(100% - 8px);
  padding: 1px 7px;
  border: 1px solid color-mix(in srgb, var(--state-warning) 45%, transparent);
  border-radius: 999px;
  background: color-mix(in srgb, var(--state-warning) 14%, var(--surface-base));
  color: var(--state-warning);
  font-size: 11px;
  line-height: 1.6;
  white-space: nowrap;
  text-overflow: ellipsis;
  overflow: hidden;
}

.dt-module-status__message {
  max-width: 92%;
  color: var(--text-secondary);
  font-size: 11px;
  opacity: 0.8;
  text-overflow: ellipsis;
  white-space: nowrap;
  overflow: hidden;
}
</style>
