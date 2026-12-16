<script setup lang="ts">
/**
 * @fileoverview 左栏里的单个业务模块项：图标、名称与摘要，选中时左侧亮一道竖条。
 */
import { DtIcon } from '@dt/ui'

import type { RuntimeGroup } from '@/config/runtimeGroups'

defineProps<{
  group: RuntimeGroup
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
    :title="group.label"
    :aria-label="group.label"
    :aria-current="active ? 'page' : undefined"
    @click="$emit('select')"
  >
    <span
      v-if="active"
      class="absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-accent-primary"
      aria-hidden="true"
    />
    <div class="flex items-center gap-2">
      <DtIcon
        :name="group.icon"
        :size="15"
        class="shrink-0"
        :class="active ? 'text-accent-primary' : 'text-text-secondary'"
      />
      <span
        class="min-w-0 flex-1 truncate text-sm font-medium"
        :class="active ? 'text-text-title' : 'text-text-primary'"
      >
        {{ group.label }}
      </span>
    </div>
    <span
      class="min-w-0 truncate text-xs text-text-secondary"
      :title="group.summary"
    >
      {{ group.summary }}
    </span>
  </button>
</template>
