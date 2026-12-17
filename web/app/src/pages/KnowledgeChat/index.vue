<script setup lang="ts">
/**
 * @fileoverview 知识库对话：对着传上来的资料多轮提问，模型自己决定检索几次，
 * 歧义时反问并给选项让人选，对话可列可改可归档（docs/KNOWLEDGE_CHAT_DESIGN.md）。
 *
 * 时间线、反问卡片、步骤卡片与助手共用同一批组件（`components/ai`）：
 * 两边渲染的是同一种东西，各画一份一定会漂。
 * ⚠ 每条召回的出处（哪个库 / 哪份文档 / 哪个位置）由模型写进答复里，
 * 这一页不另拼一份——跨库是模型自己挑的，出处必须跟着它的答复走。
 * 交互编排在 `scripts/useKnowledgeChatPage.ts`。
 */
import { computed, onMounted } from 'vue'
import { DtButton, DtNotice, DtResizableLayout, useConfirm } from '@dt/ui'

import { AppShell } from '@/components/layout'
import ChatPanel from './components/ChatPanel.vue'
import ChatSessionList from './components/ChatSessionList.vue'
import { sessionLabel } from './scripts/sessionLabel'
import { useKnowledgeChatPage } from './scripts/useKnowledgeChatPage'

const page = useKnowledgeChatPage()
const confirm = useConfirm()

/** 空态里可点的几句开场。点了直接发出去。 */
const STARTERS = [
  '这套资料里有哪些设备？',
  '冷却水出口温度的上限是多少？',
  '润滑周期是怎么规定的？',
  '我想查看设备的实时温度',
] as const

/** 标题栏上写的当前对话名；没选中时 null。 */
const selectedLabel = computed<string | null>(() => {
  const one = page.sessions.value.find(
    (each) => each.id === page.selectedId.value,
  )
  return one === undefined ? null : sessionLabel(one)
})

/** 删对话要二次确认：全部问答记录一起没，只想收起来的那条路是归档。 */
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
  <AppShell title="知识库对话" subtitle="查阅资料、查看采集点位的实时数据">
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

    <!-- ⚠ 这一页不整页滚：高度钉在视口里，时间线在面板内部自己滚，
         输入区才能一直钉在底部 -->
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
