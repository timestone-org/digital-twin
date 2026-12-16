<script setup lang="ts">
/**
 * @fileoverview 输入框里的一条待发附件：名字、概况、可展开的全文或缩略图、移除。
 * 点开是这条链的要点——用户发出去前能核对助手将要看到什么。
 *
 * ⚠ 图片走 `<img>` 而文本走 `<pre>`：图的 data URI 摊进 `<pre>` 是几兆字节的
 * 乱码，而那一条会把整个输入框撑爆。
 */
import { computed } from 'vue'
import { DtButton, DtIcon } from '@dt/ui'

import { isImage, type PendingAttachment } from '@/features/ai/attachment'

const props = defineProps<{
  attachment: PendingAttachment
  /** 全文此刻是不是摊开着。开合由外面记，同屏只摊开一条。 */
  expanded: boolean
}>()

const emit = defineEmits<{ toggle: []; remove: [] }>()

const picture = computed(() => isImage(props.attachment))
</script>

<template>
  <li class="ai-file">
    <div class="ai-file__row">
      <button
        type="button"
        class="ai-file__head"
        :aria-expanded="expanded"
        @click="emit('toggle')"
      >
        <span class="ai-file__badge" aria-hidden="true">
          <DtIcon
            :name="picture ? 'image' : 'paperclip'"
            :size="12"
            class="ai-file__clip"
          />
        </span>
        <span class="ai-file__name">{{ attachment.name }}</span>
        <span class="ai-file__meta">{{ attachment.meta }}</span>
        <DtIcon
          :name="expanded ? 'chevron-down' : 'chevron-right'"
          :size="12"
          class="ai-file__fold"
        />
      </button>
      <DtButton
        variant="ghost"
        size="xs"
        icon="close"
        :aria-label="`移除附件 ${attachment.name}`"
        @click="emit('remove')"
      />
    </div>
    <img
      v-if="expanded && picture"
      class="ai-file__thumb"
      :src="attachment.dataUri"
      :alt="`附件 ${attachment.name}`"
    />
    <pre v-else-if="expanded" class="ai-file__preview">{{
      attachment.text
    }}</pre>
  </li>
</template>

<style scoped lang="scss">
.ai-file__row {
  display: flex;
  align-items: center;
  gap: 0.25rem;
}

.ai-file__head {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 0.4375rem;
  min-width: 0;
  padding: 0.3125rem 0.5625rem 0.3125rem 0.375rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  background: var(--surface-raised);
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-caption);
  text-align: left;
  cursor: pointer;
  transition:
    border-color 0.15s ease,
    color 0.15s ease;
}

.ai-file__head:hover {
  border-color: var(--border-hover);
  color: var(--text-primary);
}

.ai-file__head:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}

.ai-file__badge {
  display: grid;
  place-items: center;
  width: 1.375rem;
  height: 1.375rem;
  flex: none;
  border-radius: var(--radius-sm);
  background: rgba(var(--accent-primary-rgb), 0.12);
}

.ai-file__clip {
  color: var(--accent-on-surface);
}

.ai-file__name {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--text-primary);
  font-weight: 500;
}

.ai-file__meta {
  flex: none;
  margin-left: auto;
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}

.ai-file__fold {
  flex: none;
  color: var(--text-disabled);
}

.ai-file__thumb {
  display: block;
  max-width: 100%;
  max-height: 10rem;
  margin-top: 0.375rem;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  object-fit: contain;
}

/* 附件全文：用户发出去前能核对助手将要看到什么 */
.ai-file__preview {
  max-height: 9rem;
  margin: 0.375rem 0 0;
  padding: 0.4375rem 0.625rem;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);
  overflow: auto;
  background: var(--surface-sunken);
  color: var(--text-secondary);
  font-family: var(--font-mono);
  font-size: var(--font-size-caption);
  line-height: 1.5;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

@media (prefers-reduced-motion: reduce) {
  .ai-file__head {
    transition: none;
  }
}
</style>
