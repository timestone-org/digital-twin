<script setup lang="ts">
/**
 * @fileoverview 图标与内置精灵的可视化平铺选择网格：内嵌在 `IcoFields` 下拉下方，
 * 让用户一眼看清图形再点选，同时保持原有 `DtSelect` 契约与键盘可达性不变。
 */
import { TWIN_2D_SPRITE_IDS, isFixedColorSprite } from '@dt/twin2d'
import type { Twin2dSpriteId } from '@dt/twin2d'
import { DtIcon, DtInput, ICONS } from '@dt/ui'
import type { IconName } from '@dt/ui'
import { computed, ref } from 'vue'

const props = defineProps<{
  mode: 'sprite' | 'name'
  modelValue: string
  spriteLabels?: Readonly<Record<Twin2dSpriteId, string>>
}>()

const emit = defineEmits<{
  pick: [value: string]
}>()

/** 按注册序列出所有 DtIcon 名字，避免 localeCompare 引起跨环境抖动。 */
const ICON_NAMES: readonly IconName[] = Object.keys(ICONS).filter(
  (key): key is IconName => Object.hasOwn(ICONS, key),
)

const query = ref('')

const filteredIcons = computed<readonly IconName[]>(() => {
  const needle = query.value.trim().toLowerCase()
  if (needle === '') return ICON_NAMES
  return ICON_NAMES.filter((name) => name.toLowerCase().includes(needle))
})

function spriteLabel(id: Twin2dSpriteId): string {
  return props.spriteLabels?.[id] ?? id
}
</script>

<template>
  <div
    v-if="mode === 'sprite'"
    class="t2ig-sprite-grid"
    role="listbox"
    aria-label="内置图标可视化网格"
    data-test="ico-sprite-grid"
  >
    <button
      v-for="id in TWIN_2D_SPRITE_IDS"
      :key="id"
      type="button"
      class="t2ig-tile t2ig-tile--sprite"
      :class="{ 't2ig-tile--active': modelValue === id }"
      :aria-selected="modelValue === id"
      :title="`${spriteLabel(id)} (${id})`"
      :data-test="`ico-sprite-tile-${id}`"
      @click="emit('pick', id)"
    >
      <span v-if="isFixedColorSprite(id)" class="t2ig-badge">多色</span>
      <svg class="t2ig-svg" viewBox="0 0 48 48" aria-hidden="true">
        <use :href="`#${id}`" />
      </svg>
      <span class="t2ig-label">{{ spriteLabel(id) }}</span>
    </button>
  </div>

  <div v-else class="flex flex-col gap-1.5" data-test="ico-name-grid">
    <DtInput
      :model-value="query"
      placeholder="筛选图标名（如 power / gauge / sun）…"
      size="sm"
      aria-label="筛选注册图标名"
      data-test="ico-name-search"
      @update:model-value="query = $event"
    />
    <div
      v-if="filteredIcons.length > 0"
      class="t2ig-name-grid"
      role="listbox"
      aria-label="注册图标可视化网格"
    >
      <button
        v-for="name in filteredIcons"
        :key="name"
        type="button"
        class="t2ig-tile t2ig-tile--name"
        :class="{ 't2ig-tile--active': modelValue === name }"
        :aria-selected="modelValue === name"
        :title="name"
        :data-test="`ico-name-tile-${name}`"
        @click="emit('pick', name)"
      >
        <DtIcon :name="name" :size="16" />
        <span class="t2ig-label">{{ name }}</span>
      </button>
    </div>
    <p
      v-else
      class="py-2 text-center text-2xs text-text-disabled"
      data-test="ico-name-empty"
    >
      无匹配图标
    </p>
  </div>
</template>

<style scoped lang="scss">
.t2ig-sprite-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 4px;
}

.t2ig-name-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 4px;
  max-height: 156px;
  padding: 2px;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
}

.t2ig-tile {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 3px;
  padding: 5px 3px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-panel);
  color: var(--text-secondary);
  cursor: pointer;

  &:hover {
    border-color: var(--border-default);
    color: var(--text-primary);
  }
}

.t2ig-tile--active {
  border-color: var(--accent-primary);
  background: color-mix(in srgb, var(--accent-primary) 12%, transparent);
  color: var(--accent-on-surface);
}

.t2ig-svg {
  width: 26px;
  height: 26px;
  padding: 2px;
  border-radius: var(--radius-sm);
  background: var(--surface-raised);
  flex-shrink: 0;
}

.t2ig-label {
  width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  text-align: center;
  font-size: 10px;
  line-height: 1.2;
}

.t2ig-badge {
  position: absolute;
  top: 2px;
  right: 2px;
  padding: 0 3px;
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--text-disabled);
  font-size: 8px;
  line-height: 1.3;
}
</style>
