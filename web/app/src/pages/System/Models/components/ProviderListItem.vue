<script setup lang="ts">
/**
 * @fileoverview 左栏里的单个供应商条目：图标、名称、接入形态与启停状态，选中时左侧亮一道竖条。
 */
import type { LlmProvider } from '@dt/contracts'
import { DtIcon, DtTag } from '@dt/ui'

defineProps<{
  provider: LlmProvider
  kindLabel: string
  active: boolean
}>()

defineEmits<{ select: [] }>()
</script>

<template>
  <button
    type="button"
    class="group relative flex w-full flex-col gap-1.5 rounded-md border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-border-focus"
    :class="
      active
        ? 'border-accent-primary/50 bg-accent-primary/10'
        : 'border-border-subtle bg-surface-sunken/40 hover:border-border-default hover:bg-accent-primary/5'
    "
    :title="provider.name"
    :aria-label="provider.name"
    :aria-pressed="active ? 'true' : 'false'"
    @click="$emit('select')"
  >
    <span
      v-if="active"
      class="absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-accent-primary"
      aria-hidden="true"
    />
    <div class="flex items-center gap-2">
      <DtIcon
        name="server"
        :size="15"
        class="shrink-0"
        :class="active ? 'text-accent-primary' : 'text-text-secondary'"
      />
      <span
        class="min-w-0 flex-1 truncate text-sm font-medium"
        :class="active ? 'text-text-title' : 'text-text-primary'"
      >
        {{ provider.name }}
      </span>
    </div>
    <div
      class="flex items-center justify-between gap-2 text-xs text-text-secondary"
    >
      <span class="min-w-0 flex-1 truncate" :title="kindLabel">
        {{ kindLabel }}
      </span>
      <DtTag size="sm" :intent="provider.is_enabled ? 'success' : 'neutral'">
        {{ provider.is_enabled ? '启用' : '停用' }}
      </DtTag>
    </div>
  </button>
</template>
