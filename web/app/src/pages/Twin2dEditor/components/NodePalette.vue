<script setup lang="ts">
/**
 * @fileoverview 节点样式调色板，合并内置与自定义样式并按分类展示缩略图，支持搜索、拖入画布及快捷编辑。
 */
import {
  TWIN_2D_BUILTIN_NODE_STYLE_MAP,
  Twin2dNodeBox,
  normalizeNodes,
} from '@dt/twin2d'
import type { Twin2dNode, Twin2dNodeSize, Twin2dNodeStyle } from '@dt/twin2d'
import { DtButton, DtEmpty, DtIcon, DtInput } from '@dt/ui'
import { computed, ref } from 'vue'
import type { CSSProperties } from 'vue'

import { TWIN_2D_STYLE_DRAG_MIME } from '../scripts/paletteDrag'
import { twin2dCategoryLabel } from '../scripts/styleCategories'
import { twin2dPreviewFit } from '../scripts/stylePreview'
import { twin2dMergedNodeStyles } from '../scripts/styleOps'

/** 调色板中的单个样式卡片项。 */
interface PaletteItem {
  id: string
  /** 样式展示名称。 */
  name: string
  /** 缩略图渲染用预览节点。 */
  node: Twin2dNode
  style: Twin2dNodeStyle
  /** 样式来源标识文本。 */
  badge: string
  /** 缩略图缩放盒定位样式。 */
  fit: CSSProperties
}

/** 调色板中的一个样式分类分组。 */
interface PaletteGroup {
  key: string
  label: string
  items: readonly PaletteItem[]
}

const props = defineProps<{
  /** 当前文档中的节点样式列表。 */
  styles: readonly Twin2dNodeStyle[]
}>()

const emit = defineEmits<{
  /** 点击样式卡片时请求添加对应节点。 */
  add: [styleId: string]
  /** 点击编辑按钮时请求打开节点样式工作台。 */
  editStyle: [styleId: string]
}>()

const THUMB_W = 78 // 缩略图宽度（CSS 像素）
const THUMB_H = 46 // 缩略图高度（CSS 像素）
const CARD_MIN = 88 // 样式卡片最小宽度（CSS 像素）
const THUMB: Twin2dNodeSize = { w: THUMB_W, h: THUMB_H } // 缩略图容器尺寸
const MAX_ZOOM = 2 // 缩略图最大放大倍率

const keyword = ref('')

/** 传递给样式表的卡片与缩略图尺寸变量。 */
const metrics: CSSProperties = {
  '--t2p-card': `${CARD_MIN}px`,
  '--t2p-thumb-w': `${THUMB_W}px`,
  '--t2p-thumb-h': `${THUMB_H}px`,
}

/** 合并内置与文档覆盖后的节点样式列表。 */
const merged = computed<readonly Twin2dNodeStyle[]>(() =>
  twin2dMergedNodeStyles(props.styles),
)

/**
 * 返回指定样式对应的来源标记文案。
 * @param id 样式 ID
 */
function badgeOf(id: string): string {
  if (!props.styles.some((style) => style.id === id)) return ''
  return TWIN_2D_BUILTIN_NODE_STYLE_MAP.has(id) ? '覆盖内置' : '自建'
}

/**
 * 构造调色板单个样式卡片项。
 * @param style 节点样式配置
 * @param node 预览节点数据
 */
function itemOf(style: Twin2dNodeStyle, node: Twin2dNode): PaletteItem {
  return {
    id: style.id,
    name: style.name !== '' ? style.name : style.id,
    node,
    style,
    badge: badgeOf(style.id),
    fit: twin2dPreviewFit(THUMB, style.size, MAX_ZOOM),
  }
}

/** 按关键词过滤后的可见样式列表。 */
const visible = computed<readonly Twin2dNodeStyle[]>(() => {
  const needle = keyword.value.trim().toLowerCase()
  if (needle === '') return merged.value
  return merged.value.filter((style) =>
    `${style.name} ${style.id} ${twin2dCategoryLabel(style.category)}`
      .toLowerCase()
      .includes(needle),
  )
})

/** 当前可见样式对应的卡片渲染项列表。 */
const items = computed<readonly PaletteItem[]>(() =>
  visible.value.flatMap((style) =>
    normalizeNodes([{ id: style.id, styleId: style.id }]).map((node) =>
      itemOf(style, node),
    ),
  ),
)

/** 按样式分类聚合后的分组列表。 */
const groups = computed<readonly PaletteGroup[]>(() => {
  const buckets = new Map<string, PaletteItem[]>()
  for (const item of items.value) {
    const bucket = buckets.get(item.style.category)
    if (bucket === undefined) buckets.set(item.style.category, [item])
    else bucket.push(item)
  }
  return [...buckets].map(([key, list]) => ({
    key,
    label: twin2dCategoryLabel(key),
    items: list,
  }))
})

/**
 * 在拖拽开始时写入待创建的节点样式 ID。
 * @param event 拖拽开始事件
 * @param styleId 目标节点样式 ID
 */
function onDragStart(event: DragEvent, styleId: string): void {
  if (event.dataTransfer === null) return
  event.dataTransfer.setData(TWIN_2D_STYLE_DRAG_MIME, styleId)
  event.dataTransfer.effectAllowed = 'copy'
}
</script>

<template>
  <div class="flex flex-col gap-2" :style="metrics" data-test="node-palette">
    <DtInput
      v-model="keyword"
      size="sm"
      placeholder="搜索样式"
      aria-label="搜索样式"
      data-test="palette-search"
    >
      <template #leading><DtIcon name="search" :size="12" /></template>
    </DtInput>

    <DtEmpty
      v-if="groups.length === 0"
      size="inline"
      icon="palette"
      title="没有匹配的样式"
      hint="请调整搜索关键词。"
      data-test="palette-empty"
    />

    <section v-for="group in groups" :key="group.key">
      <h3 class="t2p-cat">
        <span class="truncate">{{ group.label }}</span>
        <span class="t2p-count">{{ group.items.length }}</span>
      </h3>
      <div class="t2p-grid">
        <div v-for="item in group.items" :key="item.id" class="t2p-card">
          <button
            type="button"
            class="t2p-item"
            draggable="true"
            :title="`${item.name} · 拖入画布或点击添加`"
            :data-test="`palette-item-${item.id}`"
            @click="emit('add', item.id)"
            @dragstart="onDragStart($event, item.id)"
          >
            <span class="t2p-thumb">
              <span class="t2p-fit" :style="item.fit">
                <Twin2dNodeBox
                  :node="item.node"
                  :node-style="item.style"
                  :id-prefix="`palette-${item.id}`"
                />
              </span>
            </span>
            <span class="t2p-name">{{ item.name }}</span>
            <span v-if="item.badge !== ''" class="t2p-badge">{{
              item.badge
            }}</span>
          </button>
          <DtButton
            size="xs"
            variant="soft"
            intent="neutral"
            icon="pencil"
            class="t2p-edit"
            :aria-label="`编辑样式 ${item.name}`"
            :title="`编辑样式：${item.name}`"
            :data-test="`palette-edit-${item.id}`"
            @click.stop="emit('editStyle', item.id)"
          />
        </div>
      </div>
    </section>
  </div>
</template>

<style scoped lang="scss">
.t2p-cat {
  display: flex;
  gap: 6px;
  align-items: center;
  margin: 0 0 4px;
  font-size: var(--font-size-caption);
  font-weight: 600;
  color: var(--text-secondary);
}

.t2p-count {
  flex: none;
  margin-left: auto;
  color: var(--text-disabled);
  font-weight: 400;
}

.t2p-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(var(--t2p-card), 1fr));
  gap: 4px;
}

.t2p-card {
  position: relative;
  display: flex;

  &:hover .t2p-edit,
  &:focus-within .t2p-edit {
    opacity: 1;
    pointer-events: auto;
  }
}

.t2p-item {
  display: flex;
  flex: 1;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
  align-items: center;
  padding: 4px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-primary);
  cursor: grab;

  &:hover {
    border-color: var(--accent-primary);
  }

  &:active {
    cursor: grabbing;
  }
}

.t2p-edit {
  position: absolute;
  top: 2px;
  right: 2px;
  opacity: 0;
  pointer-events: none;
  transition: opacity 120ms ease;
}

.t2p-thumb {
  position: relative;
  display: block;
  overflow: hidden;
  width: var(--t2p-thumb-w);
  height: var(--t2p-thumb-h);
  pointer-events: none;
}

.t2p-fit {
  position: absolute;
  top: 50%;
  left: 50%;
}

.t2p-name {
  max-width: 100%;
  font-size: var(--font-size-caption);
  line-height: 1.2;
  text-align: center;
  overflow-wrap: anywhere;
}

.t2p-badge {
  padding: 0 4px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  color: var(--text-disabled);
  font-size: var(--font-size-caption);
}
</style>
