<script setup lang="ts">
/** @fileoverview 右栏选中参数分组的详情头卡片：名称、状态标签、说明、刷新与统计行。 */
import { DtCard, DtIconButton, DtTag } from '@dt/ui'

import type { RuntimeGroup } from '@/config/runtimeGroups'

defineProps<{
  group: RuntimeGroup
  totalCount: number
  customCount: number
  loading: boolean
  hasError: boolean
}>()

const emit = defineEmits<{ refresh: [] }>()
</script>

<template>
  <DtCard class="shrink-0">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2.5">
          <h2 class="m-0 truncate text-lg font-semibold" :title="group.label">
            {{ group.label }}
          </h2>
          <DtTag v-if="customCount > 0" size="sm" intent="info">
            {{ customCount }} 项已自定义
          </DtTag>
          <DtTag
            v-else-if="!loading && !hasError && totalCount > 0"
            size="sm"
            intent="success"
          >
            全部跟随环境默认
          </DtTag>
        </div>
        <p class="m-0 mt-1 text-xs leading-relaxed text-text-secondary">
          {{ group.intro }}
        </p>
      </div>

      <div class="flex shrink-0 flex-wrap items-center gap-2">
        <DtIconButton
          variant="ghost"
          size="sm"
          intent="neutral"
          icon="refresh-cw"
          label="刷新"
          :loading="loading"
          @click="emit('refresh')"
        />
      </div>
    </div>

    <div
      class="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1.5 border-t border-border-subtle pt-3 text-xs"
    >
      <span class="text-text-secondary">
        配置范围 <span class="text-text-primary">{{ group.summary }}</span>
      </span>
      <span v-if="!loading && !hasError" class="text-text-secondary">
        参数
        <span class="tabular-nums text-text-primary">
          共 {{ totalCount }} 项
        </span>
      </span>
      <span v-if="!loading && !hasError" class="text-text-secondary">
        已自定义
        <span class="tabular-nums text-text-primary">{{ customCount }} 项</span>
      </span>
    </div>
  </DtCard>
</template>
