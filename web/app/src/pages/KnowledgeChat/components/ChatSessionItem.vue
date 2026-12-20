<script setup lang="ts">
/** @fileoverview 对话清单中的单个会话条目，支持选中与行内改名、归档、删除操作。 */
import { computed, nextTick, ref } from 'vue'
import type { KnowledgeChatSession } from '@dt/contracts'
import { DtButton, DtIcon, DtInput } from '@dt/ui'

import { formatMinuteStamp } from '@/utils/datetime'
import { sessionLabel } from '../scripts/sessionLabel'

const props = defineProps<{
  session: KnowledgeChatSession
  active: boolean
}>()

const emit = defineEmits<{
  select: []
  rename: [title: string]
  archive: []
  remove: []
}>()

const label = computed(() => sessionLabel(props.session))
const stamp = computed(() => formatMinuteStamp(props.session.updated_at))

/** 是否处于行内改名态及对应草稿。 */
const editing = ref(false)
const draft = ref('')

/** 标题输入框引用。 */
const box = ref<{ inputEl: HTMLInputElement | null } | null>(null)

/** 进入行内改名态并聚焦输入框。 */
function startRename(): void {
  draft.value = props.session.title
  editing.value = true
  void nextTick(() => box.value?.inputEl?.focus())
}

/** 提交非空且已变更的会话标题并退出改名态。 */
function commitRename(): void {
  if (!editing.value) return
  editing.value = false
  const next = draft.value.trim()
  if (next === '' || next === props.session.title) return
  emit('rename', next)
}

/** 取消行内改名并退出编辑态。 */
function cancelRename(): void {
  editing.value = false
}
</script>

<template>
  <li class="group">
    <DtInput
      v-if="editing"
      ref="box"
      v-model="draft"
      size="sm"
      aria-label="对话标题"
      @enter="commitRename"
      @keyup.esc="cancelRename"
      @blur="commitRename"
    />
    <div
      v-else
      class="session-row relative flex items-center gap-1 rounded-md border transition-colors"
      :class="
        active
          ? 'session-row--active border-accent-primary/45 bg-accent-primary/10'
          : 'border-border-subtle bg-surface-sunken/40 hover:border-border-hover hover:bg-surface-raised'
      "
    >
      <span v-if="active" class="session-row__rail" aria-hidden="true" />
      <button
        type="button"
        class="flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2 text-left"
        :title="label"
        :aria-current="active ? 'true' : undefined"
        @click="emit('select')"
        @dblclick="startRename"
      >
        <span class="flex w-full items-center gap-2">
          <DtIcon
            name="sparkles"
            :size="14"
            :class="active ? 'text-accent-primary' : 'text-text-disabled'"
          />
          <span
            class="min-w-0 flex-1 truncate text-sm font-medium"
            :class="active ? 'text-text-title' : 'text-text-primary'"
          >
            {{ label }}
          </span>
        </span>
        <span
          class="pl-5.5 whitespace-nowrap text-xs tabular-nums text-text-secondary"
          >{{ stamp }}</span
        >
      </button>
      <div
        class="session-row__acts pointer-events-none flex shrink-0 gap-0.5 rounded-md opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100 group-focus-within:pointer-events-auto group-focus-within:opacity-100"
      >
        <DtButton
          variant="ghost"
          size="xs"
          icon="pencil"
          aria-label="改名"
          title="改名"
          @click="startRename"
        />
        <DtButton
          v-if="!session.is_archived"
          variant="ghost"
          size="xs"
          icon="folder"
          aria-label="归档"
          title="归档（不删历史）"
          @click="emit('archive')"
        />
        <DtButton
          variant="ghost"
          size="xs"
          icon="trash"
          intent="danger"
          aria-label="删除"
          title="删除"
          @click="emit('remove')"
        />
      </div>
    </div>
  </li>
</template>

<style scoped lang="scss">
.session-row--active {
  box-shadow: inset 0 1px 0 var(--fx-sheen);
}

.session-row__rail {
  position: absolute;
  top: 0.4375rem;
  bottom: 0.4375rem;
  left: 0;
  width: 3px;
  border-radius: 0 var(--radius-pill) var(--radius-pill) 0;
  background: var(--accent-primary);
  box-shadow: 0 0 8px rgba(var(--accent-primary-rgb), 0.55);
}

.session-row__acts {
  position: absolute;
  top: 50%;
  right: 0.375rem;
  transform: translateY(-50%);
  padding: 0.125rem;
  border: 1px solid var(--border-subtle);
  background: var(--surface-panel);
  box-shadow: -10px 0 14px -4px var(--surface-panel);
}
</style>
