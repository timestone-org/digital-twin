<script setup lang="ts">
/** @fileoverview 定时展示当前实例的在线上位机会话列表。 */
import { computed, onBeforeUnmount, ref, watch } from 'vue'

import type { DtDataColumn, OpcuaInstance, OpcuaSession } from '@dt/contracts'
import { DtDataView, DtNotice } from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'

import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { useViewMode } from '@/composables/useViewMode'
import { formatTimestampMs } from '@/utils/datetime'

const props = defineProps<{ instance: OpcuaInstance }>()

const SESSION_POLL_MS = 5000 // 会话列表轮询间隔毫秒数

// 在线会话表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'peer', label: '对端地址', card: 'title' },
  { key: 'username', label: '用户名', card: 'meta' },
  { key: 'connected_at', label: '连接时长', width: '10rem' },
]

const sessions = ref<OpcuaSession[]>([])
const loading = ref(false)
const error = ref<string | null>(null)
const now = ref(Date.now())
const view = useViewMode('tools-opcua-sessions')
const raced = useRacedFetch()
let timer: ReturnType<typeof setInterval> | null = null

/** 停止在线会话轮询定时器。 */
function stopPolling(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

/** 启动在线会话定时轮询。 */
function startPolling(): void {
  stopPolling()
  timer = setInterval(() => void load(), SESSION_POLL_MS)
}

/** 加载当前实例的在线会话列表。 */
async function load(): Promise<void> {
  if (!props.instance.is_running) return
  loading.value = true
  await raced.run(() => opcua.listSessions(props.instance.id), {
    ok: (result) => {
      sessions.value = result
      error.value = null
      now.value = Date.now()
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => (loading.value = false),
  })
}

/**
 * 将连接起始时间格式化为持续时长文本。
 * @param connectedAt 会话建立时间字符串
 */
function since(connectedAt: string): string {
  const started = Date.parse(connectedAt)
  if (Number.isNaN(started)) return '—'
  const seconds = Math.max(0, Math.floor((now.value - started) / 1000))
  if (seconds < 60) return `${seconds} 秒`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes} 分钟`
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分钟`
}

const fetchedAt = computed(() => formatTimestampMs(now.value))

const rows = computed(() =>
  sessions.value.map((session) => ({ id: session.session_id, ...session })),
)

watch(
  () => [props.instance.id, props.instance.is_running] as const,
  ([, running]) => {
    stopPolling()
    raced.cancel()
    sessions.value = []
    error.value = null
    loading.value = false
    if (!running) return
    void load()
    startPolling()
  },
  { immediate: true },
)

onBeforeUnmount(() => {
  stopPolling()
  raced.cancel()
})
</script>

<template>
  <div class="flex h-full min-h-0 flex-col gap-3">
    <DtNotice
      v-if="!props.instance.is_running"
      intent="info"
      icon="alert-circle"
    >
      实例未运行，不会有任何上位机会话。
    </DtNotice>

    <PageWarning
      v-if="error !== null && rows.length > 0"
      title="会话列表未更新"
      :message="`刷新失败，当前显示的是 ${fetchedAt} 的数据。${error}`"
    />

    <DtDataView
      v-model:view="view"
      class="min-h-0 flex-1"
      :columns="COLUMNS"
      :rows="rows"
      :loading="loading && rows.length === 0"
      :error="rows.length === 0 ? error : null"
      :layout="{
        fixedLayout: true,
        minWidth: '40rem',
        cardColumns: 3,
        cardMinWidth: '18rem',
      }"
      :empty="{
        title: '当前没有上位机连接',
        hint: '上位机连接成功后，将在此显示会话信息。',
      }"
      @retry="load()"
    >
      <template #summary>
        共 {{ rows.length }} 个会话 · 每 {{ SESSION_POLL_MS / 1000 }} 秒自动刷新
      </template>

      <template #cell-peer="{ row }">
        <span class="font-mono text-xs">{{ row.peer }}</span>
      </template>
      <template #cell-username="{ row }">
        <span>{{ row.username ?? '匿名' }}</span>
      </template>
      <template #cell-connected_at="{ row }">
        <span>{{ since(row.connected_at) }}</span>
      </template>
    </DtDataView>
  </div>
</template>
