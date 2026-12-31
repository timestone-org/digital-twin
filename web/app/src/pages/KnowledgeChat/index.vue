<script setup lang="ts">
/** @fileoverview 知识库对话页面，支持多轮资料检索、实时数值查看与对话会话管理。 */
import { computed, onMounted } from 'vue'
import { DtButton, DtNotice, DtResizableLayout, useConfirm } from '@dt/ui'

import { AppShell } from '@/components/layout'
import ChatPanel from './components/ChatPanel.vue'
import ChatSessionList from './components/ChatSessionList.vue'
import { sessionLabel } from './scripts/sessionLabel'
import { useKnowledgeChatPage } from './scripts/useKnowledgeChatPage'

const page = useKnowledgeChatPage()
const confirm = useConfirm()

// 空态快捷开场提问列表
const STARTERS = [
  '这套资料里有哪些核心设备与运行标准？',
  '我想查看设备的实时温度与报警设定值',
  '帮我分析近7天冷机功率趋势并画对比图',
  '按知识库规程绘制冷机异常排查流程图',
] as const

/** 当前选中对话的标题，未选中时为 null。 */
const selectedLabel = computed<string | null>(() => {
  const one = page.sessions.value.find(
    (each) => each.id === page.selectedId.value,
  )
  return one === undefined ? null : sessionLabel(one)
})

/**
 * 经用户确认后永久删除指定对话。
 * @param sessionId 待删除的对话标识
 */
async function removeSession(sessionId: string): Promise<void> {
  const one = page.sessions.value.find((each) => each.id === sessionId)
  const name = one === undefined ? '这个对话' : sessionLabel(one)
  const accepted = await confirm.ask({
    title: '删除对话',
    message: `删除对话「${name}」将永久删除全部问答记录。如需保留记录，可选择「归档」。`,
    confirmText: '删除',
    danger: true,
  })
  if (!accepted) return
  await page.remove(sessionId)
}

onMounted(() => void page.reload())
</script>

<template>
  <AppShell
    title="智能问答"
    subtitle="查阅知识库、监控与分析点位数据、绘制流程图"
  >
    <template #actions>
      <DtButton
        size="sm"
        icon="plus"
        :disabled="page.isLoading.value"
        @click="page.create"
      >
        新对话
      </DtButton>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-4">
      <DtNotice v-if="page.error.value !== ''" intent="danger">
        {{ page.error.value }}
      </DtNotice>

      <DtResizableLayout
        class="min-h-0 flex-1"
        :panes="[
          {
            id: 'sessions',
            label: '对话列表',
            size: 1,
            minSize: 200,
            maxSize: 360,
          },
          { id: 'chat', label: '对话内容', size: 3, minSize: 320 },
        ]"
        :stack-at="1000"
        storage-key="dt.knowledge-chat.layout"
      >
        <template #sessions>
          <aside class="flex h-full min-h-0 min-w-0 flex-col">
            <ChatSessionList
              :sessions="page.sessions.value"
              :selected-id="page.selectedId.value"
              :loading="page.isLoading.value"
              :show-archived="page.showArchived.value"
              @select="page.select"
              @rename="page.rename"
              @archive="page.archive"
              @remove="removeSession"
              @update:show-archived="(v) => void page.setShowArchived(v)"
            />
          </aside>
        </template>

        <template #chat>
          <section class="flex h-full min-h-0 min-w-0 flex-col">
            <ChatPanel
              :key="page.selectedId.value ?? 'new'"
              :chat="page.chat"
              :title="selectedLabel"
              :starters="STARTERS"
              :speech-enabled="page.isAsrEnabled.value"
              :live-card-limit="page.liveCardLimit?.value"
              :bases="page.bases.value"
              :scope="page.scope.value"
              @send="(text, effort) => void page.send(text, effort)"
              @scope="(ids: string[] | null) => void page.setScope(ids)"
            />
          </section>
        </template>
      </DtResizableLayout>
    </div>
  </AppShell>
</template>
