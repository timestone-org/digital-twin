<script setup lang="ts">
/** @fileoverview 对话清单卡片，支持搜索与状态筛选并向外透传会话操作。 */
import { computed, ref } from 'vue'
import type { DtSegmentedOption, KnowledgeChatSession } from '@dt/contracts'
import {
  DtCard,
  DtEmpty,
  DtInput,
  DtSegmented,
  DtSkeleton,
  DtTag,
} from '@dt/ui'

import { sessionLabel } from '../scripts/sessionLabel'
import ChatSessionItem from './ChatSessionItem.vue'

const props = withDefaults(
  defineProps<{
    sessions: readonly KnowledgeChatSession[]
    selectedId: string | null
    /** 是否正在加载对话清单。 */
    loading?: boolean
    /** 是否展示已归档对话。 */
    showArchived?: boolean
  }>(),
  { loading: false, showArchived: false },
)

const emit = defineEmits<{
  select: [sessionId: string]
  rename: [sessionId: string, title: string]
  archive: [sessionId: string]
  remove: [sessionId: string]
  'update:showArchived': [archived: boolean]
}>()

// 对话状态筛选页签
const ARCHIVE_TABS: readonly DtSegmentedOption[] = [
  { value: 'active', label: '进行中' },
  { value: 'archived', label: '已归档' },
]

const searchQuery = ref('')

const filteredSessions = computed(() => {
  const needle = searchQuery.value.trim().toLowerCase()
  if (needle === '') return props.sessions
  return props.sessions.filter((one) =>
    sessionLabel(one).toLowerCase().includes(needle),
  )
})

/**
 * 切换对话状态筛选视图。
 * @param value 选中的筛选页签值
 */
function onFilterChange(value: string): void {
  emit('update:showArchived', value === 'archived')
}
</script>

<template>
  <DtCard icon="sparkles" title="对话" class="flex min-h-0 flex-1 flex-col">
    <template #actions>
      <DtTag v-if="sessions.length !== 0" size="sm">
        {{ sessions.length }}
      </DtTag>
    </template>

    <div class="mb-2 flex shrink-0 flex-col gap-2">
      <DtSegmented
        size="sm"
        block
        aria-label="对话状态筛选"
        data-test="session-archive-filter"
        :model-value="showArchived ? 'archived' : 'active'"
        :options="ARCHIVE_TABS"
        @update:model-value="onFilterChange"
      />
      <DtInput
        v-if="sessions.length > 0 || searchQuery !== ''"
        v-model="searchQuery"
        size="sm"
        clearable
        placeholder="搜索对话…"
        aria-label="搜索对话"
        data-test="session-search"
      />
    </div>

    <div class="relative min-h-0 flex-1">
      <div class="absolute inset-0 overflow-y-auto">
        <div
          v-if="loading && sessions.length === 0"
          class="flex flex-col gap-2"
        >
          <DtSkeleton v-for="row in 4" :key="row" class="h-14 w-full" />
        </div>
        <DtEmpty
          v-else-if="sessions.length === 0"
          icon="sparkles"
          :title="showArchived ? '暂无已归档对话' : '暂无对话记录'"
          :hint="
            showArchived
              ? '归档后的历史对话会保存在这里。'
              : '发送消息后将自动创建对话。'
          "
        />
        <DtEmpty
          v-else-if="filteredSessions.length === 0"
          icon="search"
          title="没有匹配的对话"
          hint="试试换一个关键词。"
          data-test="session-search-empty"
        />
        <ul v-else class="flex flex-col gap-2">
          <ChatSessionItem
            v-for="one in filteredSessions"
            :key="one.id"
            :session="one"
            :active="one.id === selectedId"
            @select="$emit('select', one.id)"
            @rename="$emit('rename', one.id, $event)"
            @archive="$emit('archive', one.id)"
            @remove="$emit('remove', one.id)"
          />
        </ul>
      </div>
    </div>
  </DtCard>
</template>
