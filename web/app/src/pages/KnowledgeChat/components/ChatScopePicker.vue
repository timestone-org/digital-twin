<script setup lang="ts">
/** @fileoverview 对话检索范围选择器，默认不限范围，支持勾选特定知识库。 */
import { computed, ref } from 'vue'
import type { KnowledgeChatScopeBase } from '@dt/contracts'
import { DtCheckbox, DtIcon, DtPagination, DtPopover, DtTag } from '@dt/ui'

import type { KnowledgeBase } from '@/api/knowledge'
import {
  MAX_SCOPE_BASES,
  canComplementScope,
  idsOf,
  scopeLabel,
  toggled,
} from '../scripts/chatScope'

const props = defineProps<{
  /** 可选的知识库列表。 */
  bases: readonly KnowledgeBase[]
  /** 当前检索范围，null 表示全部知识库。 */
  scope: readonly KnowledgeChatScopeBase[] | null
  /** 是否禁用范围修改。 */
  disabled: boolean
}>()

const emit = defineEmits<{ change: [ids: string[] | null] }>()

const page = ref(1)
const PAGE_SIZE = 20 // 单页展示的知识库数量
const hasPages = computed(() => props.bases.length > PAGE_SIZE)
const visibleBases = computed(() => {
  const current = Math.max(
    1,
    Math.min(page.value, Math.ceil(props.bases.length / PAGE_SIZE)),
  )
  return props.bases.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
})

const label = computed(() => scopeLabel(props.scope))
const picked = computed(() => idsOf(props.scope))
/** 当前范围中已不存在的知识库。 */
const missing = computed(() =>
  (props.scope ?? []).filter((one) => one.is_missing),
)
/** 是否仅剩最后一个已选知识库。 */
const isLast = computed(() => picked.value?.length === 1)
/** 是否已达到单条对话允许限定的知识库数量上限。 */
const isAtLimit = computed(
  () => picked.value !== null && picked.value.length >= MAX_SCOPE_BASES,
)
/** 从全部知识库收窄时是否切换为直接勾选单个知识库。 */
const isDirectPick = computed(
  () => picked.value === null && !canComplementScope(props.bases.length),
)
/** 是否展示知识库数量上限提示。 */
const showLimitHint = computed(() => isAtLimit.value || isDirectPick.value)

/**
 * 判断指定知识库当前是否处于选中状态。
 * @param baseId 知识库标识
 */
function isPicked(baseId: string): boolean {
  if (picked.value !== null) return picked.value.includes(baseId)
  return !isDirectPick.value
}

/**
 * 切换指定知识库的选中状态并通知外层更新范围。
 * @param baseId 知识库标识
 */
function toggle(baseId: string): void {
  if (props.disabled) return
  const next = toggled(props.scope, baseId, props.bases)
  const current = picked.value
  if (
    current !== null &&
    next.length === current.length &&
    next.every((id, index) => id === current[index])
  ) {
    return
  }
  emit('change', next)
}
</script>

<template>
  <div class="chat-scope">
    <DtPopover side="top" align="start" :disabled="disabled">
      <template #default="{ toggle: open, isOpen, panelId }">
        <button
          type="button"
          class="chat-scope__trigger"
          :class="{ 'is-open': isOpen, 'is-narrowed': scope !== null }"
          :disabled="disabled"
          aria-haspopup="dialog"
          :aria-expanded="isOpen"
          :aria-controls="panelId"
          :title="`当前对话检索范围为${label}`"
          @click="open"
        >
          <DtIcon name="layers" :size="13" />
          <span class="chat-scope__label">范围 · {{ label }}</span>
          <DtIcon
            :name="isOpen ? 'chevron-up' : 'chevron-down'"
            :size="12"
            class="chat-scope__caret"
          />
        </button>
      </template>

      <template #content>
        <div class="chat-scope__panel">
          <p class="chat-scope__head">对话检索范围</p>

          <DtCheckbox
            :model-value="scope === null"
            :disabled="scope === null"
            label="全部知识库"
            @update:model-value="emit('change', null)"
          />

          <ul class="chat-scope__list">
            <li v-for="one in visibleBases" :key="one.id">
              <DtCheckbox
                :model-value="isPicked(one.id)"
                :disabled="
                  (isLast && isPicked(one.id)) ||
                  (isAtLimit && !isPicked(one.id))
                "
                :label="one.name"
                @update:model-value="toggle(one.id)"
              />
            </li>
          </ul>

          <p v-if="showLimitHint" class="chat-scope__hint">
            最多限定 {{ MAX_SCOPE_BASES }} 个知识库
          </p>

          <DtPagination
            v-if="hasPages"
            v-model:page="page"
            :size="PAGE_SIZE"
            :total="bases.length"
            :size-options="[PAGE_SIZE]"
            aria-label="检索范围知识库分页"
          />

          <p v-if="bases.length === 0" class="chat-scope__empty">
            暂无可用知识库
          </p>

          <ul v-if="missing.length > 0" class="chat-scope__list">
            <li
              v-for="one in missing"
              :key="one.base_id"
              class="chat-scope__gone"
            >
              <span>{{ one.name || one.base_id }}</span>
              <DtTag intent="warning">已不存在</DtTag>
            </li>
          </ul>
        </div>
      </template>
    </DtPopover>
  </div>
</template>

<style scoped lang="scss">
.chat-scope {
  display: flex;
  padding-bottom: 0.4375rem;
}

.chat-scope__trigger {
  display: inline-flex;
  align-items: center;
  gap: 0.3125rem;
  padding: 0.1875rem 0.625rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-pill);
  background: var(--surface-panel);
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    background 0.15s ease,
    color 0.15s ease;

  &.is-narrowed {
    border-color: rgba(var(--accent-primary-rgb), 0.45);
    background: rgba(var(--accent-primary-rgb), 0.1);
    color: var(--accent-on-surface);
  }

  &:hover:not(:disabled),
  &.is-open {
    border-color: var(--accent-primary);
    background: var(--surface-raised);
    color: var(--text-primary);
  }

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: 1px;
  }

  &:disabled {
    cursor: not-allowed;
    opacity: 0.6;
  }
}

.chat-scope__label {
  max-width: 16rem;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.chat-scope__caret {
  color: var(--text-disabled);
}

.chat-scope__panel {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  min-width: 14rem;
  max-height: 18rem;
  overflow-y: auto;
}

.chat-scope__head {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
  font-weight: 600;
}

.chat-scope__list {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.chat-scope__empty {
  margin: 0;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

.chat-scope__hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

.chat-scope__gone {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 0.5rem;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

@media (prefers-reduced-motion: reduce) {
  .chat-scope__trigger {
    transition: none;
  }
}
</style>
