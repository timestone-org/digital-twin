<script setup lang="ts">
/** @fileoverview 运行参数卡片视图：名称、环境变量、取值对照、改动来源与编辑入口。 */
import { computed } from 'vue'
import type { RuntimeParamItem } from '@dt/contracts'
import { DtButton, DtCard, DtTag } from '@dt/ui'

import { formatParamAudit } from '../scripts/runtimeParamsMeta'
import ParamTierTag from './ParamTierTag.vue'
import ParamValueDisplay from './ParamValueDisplay.vue'

const props = defineProps<{
  item: RuntimeParamItem
  canEdit: boolean
}>()

const emit = defineEmits<{ edit: [key: string] }>()

const auditText = computed(() => formatParamAudit(props.item))
</script>

<template>
  <DtCard padding="sm" class="param-card flex min-w-0 flex-col">
    <template #header>
      <div class="flex w-full min-w-0 flex-col gap-1">
        <div class="flex items-center justify-between gap-2">
          <h3
            class="m-0 min-w-0 truncate font-display text-sm font-semibold text-text-title"
            :title="item.label"
          >
            {{ item.label }}
          </h3>
          <ParamTierTag :tier="item.tier" class="shrink-0" />
        </div>
        <div class="flex min-w-0 items-center gap-2">
          <code
            class="min-w-0 truncate font-mono text-2xs text-accent-secondary"
            :title="item.envName"
          >
            {{ item.envName }}
          </code>
          <DtTag v-if="item.overridden" size="sm" intent="info" class="shrink-0"
            >自定义</DtTag
          >
        </div>
      </div>
    </template>

    <div class="flex flex-1 flex-col gap-3">
      <p class="m-0 text-xs leading-relaxed text-text-secondary">
        {{ item.hint || '—' }}
      </p>

      <dl
        class="m-0 grid grid-cols-2 gap-x-3 gap-y-2 rounded-md border border-border-subtle bg-surface-sunken px-3 py-2"
      >
        <div class="min-w-0">
          <dt class="text-3xs text-text-disabled">当前生效值</dt>
          <dd class="m-0 mt-1 min-w-0">
            <ParamValueDisplay :item="item" mode="current" />
          </dd>
        </div>
        <div class="min-w-0">
          <dt class="text-3xs text-text-disabled">环境默认值</dt>
          <dd class="m-0 mt-1 min-w-0">
            <ParamValueDisplay :item="item" mode="default" />
          </dd>
        </div>
      </dl>

      <p
        class="m-0 text-2xs"
        :class="auditText ? 'text-text-secondary' : 'text-text-disabled'"
      >
        {{ auditText ?? '跟随部署环境变量' }}
      </p>
    </div>

    <div
      v-if="canEdit"
      class="mt-3 flex justify-end border-t border-border-subtle pt-2"
    >
      <DtButton
        variant="ghost"
        intent="neutral"
        size="sm"
        icon="pencil"
        :aria-label="'编辑' + item.label"
        @click="emit('edit', item.key)"
      >
        编辑
      </DtButton>
    </div>
  </DtCard>
</template>
