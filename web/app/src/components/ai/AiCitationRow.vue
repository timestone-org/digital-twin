<script setup lang="ts">
/** @fileoverview 单条引用展示组件，显示角标与位置摘要，并支持展开查看原文摘录、PDF 原件及引用图片。 */
import { computed, onUnmounted, ref, watch } from 'vue'
import { DtButton, DtIcon } from '@dt/ui'
import type { KnowledgeCitation } from '@dt/contracts'

import { readFigureBytes } from '@/api/knowledge'
import { useRacedFetch } from '@/composables/useRacedFetch'
import AiCitationPdf from './AiCitationPdf.vue'

const props = defineProps<{ item: KnowledgeCitation }>()

const location = computed(() => {
  const { where, heading_path, page, page_end } = props.item
  const pages = page
    ? `第 ${page_end && page_end > page ? `${page}–${page_end}` : page} 页`
    : ''
  const label = where.trim() || pages
  const heading = heading_path?.trim() ?? ''
  return [label, heading && !label.includes(heading) ? heading : '']
    .filter(Boolean)
    .join(' · ')
})
const preview = computed(() => {
  const text =
    props.item.text?.trim() ||
    props.item.figures?.find((fig) => fig.caption)?.caption
  return (
    text || (props.item.figures?.length ? '查看引用图片' : '未保存原文摘录')
  )
})

const isOpen = ref(false)
const isPreviewOpen = ref(false)
const pdfPage = computed(() => {
  const { document_title, page } = props.item
  return document_title.toLowerCase().endsWith('.pdf') &&
    page !== null &&
    Number.isInteger(page) &&
    page > 0
    ? page
    : null
})
const shown = ref<Record<string, string>>({})
const race = useRacedFetch()

/** 释放当前持有的全部图片预览地址并清空映射。 */
function release(): void {
  for (const url of Object.values(shown.value)) URL.revokeObjectURL(url)
  shown.value = {}
}

/**
 * 拉取当前引用关联的全部图片内容。
 * @param signal 取消请求信号
 */
async function fetched(signal: AbortSignal): Promise<[string, Blob][]> {
  const made: [string, Blob][] = []
  for (const figure of props.item.figures ?? []) {
    try {
      made.push([
        figure.id,
        await readFigureBytes(props.item.document_id, figure.id, signal),
      ])
      // eslint-disable-next-line no-empty
    } catch {}
  }
  return made
}

watch(isOpen, (open) => {
  if (!open) {
    race.cancel()
    release()
    return
  }
  void race.run(fetched, {
    ok: (got) => {
      shown.value = Object.fromEntries(
        got.map(([id, blob]) => [id, URL.createObjectURL(blob)]),
      )
    },
    fail: () => undefined,
    settled: () => undefined,
  })
})

onUnmounted(() => {
  race.cancel()
  release()
})
</script>

<template>
  <li>
    <button
      type="button"
      class="cites__row"
      :aria-expanded="isOpen"
      @click="isOpen = !isOpen"
    >
      <span class="cites__mark">{{ item.marker }}</span>
      <span class="cites__summary">
        <span v-if="location" class="cites__where">{{ location }}</span>
        <span v-if="!isOpen || !item.text?.trim()" class="cites__preview">{{
          preview
        }}</span>
        <span v-else-if="!location">原文摘录</span>
      </span>
      <DtIcon
        :name="isOpen ? 'chevron-down' : 'chevron-right'"
        :size="13"
        class="cites__fold"
      />
    </button>
    <div v-if="isOpen" class="cites__body">
      <p v-if="item.text?.trim()" class="cites__text">{{ item.text }}</p>
      <DtButton
        v-if="pdfPage !== null"
        class="cites__open-pdf"
        size="sm"
        variant="outline"
        icon="scan-eye"
        @click="isPreviewOpen = true"
      >
        打开原件第 {{ pdfPage }} 页
      </DtButton>
      <figure v-for="fig in item.figures" :key="fig.id" class="cites__figure">
        <img
          v-if="shown[fig.id]"
          :src="shown[fig.id]"
          :alt="fig.caption || '引用文档中的图片'"
        />
        <figcaption v-if="fig.caption">{{ fig.caption }}</figcaption>
      </figure>
    </div>
    <AiCitationPdf
      v-if="isPreviewOpen && pdfPage !== null"
      :document-id="item.document_id"
      :title="item.document_title"
      :page="pdfPage"
      @close="isPreviewOpen = false"
    />
  </li>
</template>

<style scoped lang="scss">
.cites__row {
  display: flex;
  align-items: flex-start;
  gap: 0.5rem;
  width: 100%;
  padding: 0.3125rem 0.4375rem;
  border: 1px solid transparent;
  border-radius: var(--radius-sm);
  background: transparent;
  color: var(--text-secondary);
  font: inherit;
  font-size: var(--font-size-caption);
  text-align: left;
  cursor: pointer;
  transition:
    background 0.15s ease,
    border-color 0.15s ease;
}

.cites__row:hover {
  border-color: var(--border-subtle);
  background: var(--surface-raised);
}

.cites__row:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: -1px;
}

.cites__mark {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  padding: 0 0.3125rem;
  border-radius: var(--radius-pill);
  background: rgba(var(--accent-primary-rgb), 0.12);
  color: var(--accent-on-surface);
  font-size: var(--font-size-compact);
  font-weight: 600;
  line-height: 1.4;
}

.cites__summary {
  display: grid;
  gap: 0.125rem;
  flex: 1;
  min-width: 0;
  overflow-wrap: anywhere;
}

.cites__where {
  color: var(--text-secondary);
}

.cites__preview {
  display: -webkit-box;
  overflow: hidden;
  -webkit-line-clamp: 2;
  -webkit-box-orient: vertical;
  color: var(--text-primary);
  line-height: 1.5;
}

.cites__fold {
  flex: none;
  margin-top: 0.1875rem;
  color: var(--text-disabled);
}

.cites__body {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.5rem;
  margin: 0.1875rem 0 0.375rem 1.375rem;
  padding: 0.5rem 0.625rem;
  border: 1px solid var(--border-subtle);
  border-left: 2px solid rgba(var(--accent-primary-rgb), 0.45);
  border-radius: 0 var(--radius-sm) var(--radius-sm) 0;
  background: var(--surface-sunken);
}

.cites__text {
  margin: 0;
  color: var(--text-primary);
  font-size: var(--font-size-caption);
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.cites__figure {
  margin: 0;
}

.cites__figure img {
  display: block;
  max-width: min(100%, 22rem);
  height: auto;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-sm);
}

.cites__figure figcaption {
  padding-top: 0.1875rem;
  color: var(--text-secondary);
  font-size: var(--font-size-caption);
}

@media (prefers-reduced-motion: reduce) {
  .cites__row {
    transition: none;
  }
}
</style>
