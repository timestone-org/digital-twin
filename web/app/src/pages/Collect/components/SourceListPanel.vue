<script setup lang="ts">
/**
 * @fileoverview 左栏的数据源列表卡片：骨架 / 错误 / 空态 / 列表四态。
 * 选择与刷新都冒泡给主从页，本组件不发请求。
 */
import { computed } from 'vue'
import type { CollectProtocol, CollectSource } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtInput,
  DtPagination,
  DtSkeleton,
  DtTag,
  DtIconButton,
} from '@dt/ui'

import PermGuard from '@/components/PermGuard.vue'
import { protocolLabel } from '@/features/collect/protocols'
import SourceListItem from './SourceListItem.vue'

const props = defineProps<{
  protocol: CollectProtocol
  keyword?: string
  page?: number
  size?: number
  total?: number
  isFiltered?: boolean
  sources: readonly CollectSource[]
  loading: boolean
  error: string | null
  activeId: string | null
}>()

const emptyHint = computed(
  () => `新增 ${protocolLabel(props.protocol)} 数据源，随后配置采集点位。`,
)

defineEmits<{
  'update:keyword': [value: string]
  search: []
  page: [value: number]
  select: [id: string]
  reload: []
  create: []
}>()
/** 头上的计数跟分页器一样给总数；没给总数时退回本页条数。 */
const count = computed(() => props.total ?? props.sources.length)
const hasPages = computed(() => (props.total ?? 0) > (props.size ?? 100))
</script>

<template>
  <DtCard icon="server" title="数据源" class="flex min-h-0 flex-1 flex-col">
    <template #actions>
      <DtTag v-if="count !== 0" size="sm">
        {{ count }}
      </DtTag>
      <DtButton
        variant="ghost"
        size="sm"
        icon="refresh-cw"
        intent="neutral"
        aria-label="刷新数据源列表"
        :loading="loading"
        @click="$emit('reload')"
      />
    </template>

    <div class="mb-3 flex flex-nowrap items-center gap-2">
      <DtInput
        :model-value="keyword ?? ''"
        class="min-w-0 flex-1"
        size="sm"
        placeholder="搜索数据源名称或编码"
        @update:model-value="$emit('update:keyword', $event)"
        @enter="$emit('search')"
      />
      <DtIconButton
        class="shrink-0"
        variant="outline"
        size="sm"
        intent="neutral"
        icon="search"
        label="查找"
        @click="$emit('search')"
      />
    </div>
    <div class="relative min-h-0 flex-1">
      <div class="absolute inset-0 overflow-y-auto">
        <!-- 骨架 -->
        <div v-if="loading && sources.length === 0" class="flex flex-col gap-2">
          <DtSkeleton v-for="row in 4" :key="row" class="h-14 w-full" />
        </div>
        <!-- 错误 -->
        <DtEmpty
          v-else-if="error !== null"
          icon="alert-triangle"
          title="加载数据源失败"
          :hint="error"
        >
          <DtButton variant="outline" size="sm" @click="$emit('reload')">
            重试
          </DtButton>
        </DtEmpty>
        <!-- 空 -->
        <DtEmpty
          v-else-if="sources.length === 0"
          icon="server"
          :title="isFiltered ? '没有匹配的数据源' : '暂无数据源'"
          :hint="isFiltered ? '请调整搜索关键词。' : emptyHint"
        >
          <PermGuard :codes="[PERMISSION_CODES.collectManage]">
            <DtButton
              size="sm"
              variant="solid"
              intent="primary"
              icon="plus"
              @click="$emit('create')"
              >新增数据源</DtButton
            >
          </PermGuard>
        </DtEmpty>
        <!-- 列表 -->
        <div v-else class="flex flex-col gap-2">
          <SourceListItem
            v-for="one in sources"
            :key="one.id"
            :source="one"
            :active="one.id === activeId"
            @select="$emit('select', one.id)"
          />
        </div>
      </div>
    </div>
    <DtPagination
      v-if="hasPages"
      class="mt-3 shrink-0"
      aria-label="数据源分页"
      :page="page ?? 1"
      :size="size ?? 100"
      :size-options="[size ?? 100]"
      :total="count"
      :disabled="loading"
      @update:page="$emit('page', $event)"
    />
  </DtCard>
</template>
