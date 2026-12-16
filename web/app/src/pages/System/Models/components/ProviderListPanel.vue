<script setup lang="ts">
/**
 * @fileoverview 左栏的供应商列表卡片：骨架 / 错误 / 空态 / 列表四态。
 * 选择与刷新都冒泡给主从工作区，本组件不发请求。
 */
import type { LlmProvider, LlmProviderKind } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtIconButton,
  DtSkeleton,
  DtTag,
} from '@dt/ui'

import ProviderListItem from './ProviderListItem.vue'

defineProps<{
  providers: readonly LlmProvider[]
  kindsByCode: ReadonlyMap<string, LlmProviderKind>
  selectedId: string | null
  loading: boolean
  error: string | null
  canManage: boolean
}>()

const emit = defineEmits<{
  select: [providerId: string]
  retry: []
}>()
</script>

<template>
  <DtCard icon="server" title="供应商" class="flex min-h-0 flex-1 flex-col">
    <template #actions>
      <DtTag v-if="providers.length !== 0" size="sm">
        {{ providers.length }}
      </DtTag>
      <DtIconButton
        variant="ghost"
        size="sm"
        intent="neutral"
        icon="refresh-cw"
        label="刷新供应商列表"
        :loading="loading"
        @click="emit('retry')"
      />
    </template>

    <div class="relative min-h-0 flex-1">
      <div class="absolute inset-0 overflow-y-auto">
        <div
          v-if="loading && providers.length === 0"
          class="flex flex-col gap-2"
        >
          <DtSkeleton v-for="row in 4" :key="row" class="h-14 w-full" />
        </div>
        <DtEmpty
          v-else-if="error !== null"
          icon="alert-triangle"
          title="加载失败"
          :hint="error"
        >
          <DtButton variant="outline" size="sm" @click="emit('retry')">
            重试
          </DtButton>
        </DtEmpty>
        <DtEmpty
          v-else-if="providers.length === 0"
          icon="server"
          title="暂无供应商"
          :hint="canManage ? '新建供应商后，即可登记模型和分配用途。' : ''"
        />
        <div
          v-else
          class="flex flex-col gap-2"
          role="group"
          aria-label="选择供应商"
        >
          <ProviderListItem
            v-for="provider in providers"
            :key="provider.id"
            :provider="provider"
            :kind-label="kindsByCode.get(provider.kind)?.label ?? provider.kind"
            :active="selectedId === provider.id"
            @select="emit('select', provider.id)"
          />
        </div>
      </div>
    </div>
  </DtCard>
</template>
