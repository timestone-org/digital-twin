<script setup lang="ts">
/** @fileoverview 左侧数据源列表中的单个条目，展示名称、端点与状态徽标。 */
import { DtIcon } from '@dt/ui'
import type { CollectSource } from '@dt/contracts'

import SourceStateTag from './SourceStateTag.vue'

defineProps<{
  source: CollectSource
  active?: boolean
}>()

defineEmits<{ select: [] }>()
</script>

<template>
  <button
    type="button"
    class="group relative flex w-full flex-col gap-1.5 rounded-md border px-3 py-2.5 text-left transition-colors"
    :class="
      active
        ? 'border-accent-primary/50 bg-accent-primary/10'
        : 'border-border-subtle bg-surface-sunken/40 hover:border-border-default hover:bg-accent-primary/5'
    "
    @click="$emit('select')"
  >
    <span
      v-if="active"
      class="absolute left-0 top-1/2 h-6 w-0.5 -translate-y-1/2 rounded-r bg-accent-primary"
    />
    <div class="flex min-w-0 items-center gap-2" data-test="source-name-row">
      <DtIcon
        name="server"
        :size="15"
        class="shrink-0"
        :class="active ? 'text-accent-primary' : 'text-text-secondary'"
      />
      <span
        class="min-w-0 flex-1 truncate text-sm font-medium"
        :class="active ? 'text-text-title' : 'text-text-primary'"
        :title="source.name"
      >
        {{ source.name }}
      </span>
    </div>
    <div class="flex min-w-0 items-center" data-test="source-status-row">
      <SourceStateTag
        :runtime="source.runtime"
        :is-enabled="source.is_enabled"
      />
    </div>
    <span
      class="block w-full truncate font-mono text-2xs text-text-disabled"
      :title="source.endpoint"
    >
      {{ source.endpoint }}
    </span>
  </button>
</template>
