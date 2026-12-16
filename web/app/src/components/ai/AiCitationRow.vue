<script setup lang="ts">
/**
 * @fileoverview 引用里的一条：角标 + 位置，点开是原文与那几张图。
 *
 * ⚠ 单拎成一个件是为了让父件的模板嵌套不超过 6 层（闸门守着）。它同时也让
 * 「一条引用长什么样」有了一个可以单测的落点。
 *
 * ⚠ 图**不能把端点地址写进 `<img src>`**：浏览器给图片请求带不上
 * `Authorization`，而知识库的图要认人（与素材那条匿名可读的 `/oss/` 不同）。
 * 写进 src 的表现是整张图 401、界面上一个碎图标，且不报任何错。所以这里取
 * 字节、转 object URL，并在卸载与收起时 revoke。
 */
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

/** ⚠ 默认收起：依据是给要核对的人看的，摊开会把答案挤到屏幕外。 */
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
/** 图 id → 这一张的 object URL。取不回来的那一张不在表里，于是不渲染。 */
const shown = ref<Record<string, string>>({})
/** ⚠ 快速开合会让先发的那一次后返回：走统一的竞态防护，不手搓序号。 */
const race = useRacedFetch()

/** 放掉手上全部的 object URL。⚠ 不放的话每翻一条依据就漏一批。 */
function release(): void {
  for (const url of Object.values(shown.value)) URL.revokeObjectURL(url)
  shown.value = {}
}

/** 取回这一条引用带的那几张图的字节。 */
async function fetched(signal: AbortSignal): Promise<[string, Blob][]> {
  const made: [string, Blob][] = []
  for (const figure of props.item.figures ?? []) {
    try {
      made.push([
        figure.id,
        await readFigureBytes(props.item.document_id, figure.id, signal),
      ])
    } catch {
      // 取不回来的那一张就不摆出来。⚠ 不弹错：一张图取不到不该盖住答案
    }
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

/* 角标：与正文里那个字符同一个字形，胶囊底色强化可点与回查感 */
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
