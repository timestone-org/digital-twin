<script setup lang="ts">
/** @fileoverview 运行态视点切换控件，支持列表面板与下拉选择两种展示方式。 */
import type { TwinCamera, TwinViewpointMode } from '@dt/twin-config'
import { DtSelect, type DtSelectDisplay } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{
  items: readonly TwinCamera[]
  /** 当前停在哪个视点；空串 = 还没切过。 */
  activeId: string
  mode: TwinViewpointMode
  /** 开着时按钮上提示对应的数字键。 */
  keyboard: boolean
  /** 下拉选择框触发器宽度（px）；空值跟随布局默认。 */
  dropdownWidth?: number | null | undefined
  /** 下拉浮层列表宽度（px）；空值按内容自适应。 */
  menuWidth?: number | null | undefined
  /** 下拉浮层首选展开方向；底部停靠时向上展开。 */
  placement?: 'bottom' | 'top' | undefined
}>()

const emit = defineEmits<{ pick: [string] }>()

/**
 * 获取视点的显示名称。
 * @param camera 视点配置
 * @param index 视点序号下标
 */
function labelOf(camera: TwinCamera, index: number): string {
  return camera.name === '' ? `视点 ${index + 1}` : camera.name
}

const options = computed(() =>
  props.items.map((camera, index) => ({
    value: camera.id,
    label: `${index + 1}. ${labelOf(camera, index)}`,
  })),
)

/** 下拉模式下的当前选中视点标识。 */
const selected = computed(() => props.activeId || (props.items[0]?.id ?? ''))
const isTourPosition = computed(
  () =>
    props.activeId !== '' &&
    !props.items.some((camera) => camera.id === props.activeId),
)

const MAX_DIGIT_SHORTCUT = 9 // 支持数字键快捷键的最大视点数

/**
 * 判断指定视点是否分配了数字快捷键。
 * @param index 视点序号下标
 */
function hasShortcut(index: number): boolean {
  return props.keyboard && index < MAX_DIGIT_SHORTCUT
}

/**
 * 生成视点按钮的悬停提示文案。
 * @param camera 视点配置
 * @param index 视点序号下标
 */
function titleOf(camera: TwinCamera, index: number): string {
  const name = labelOf(camera, index)
  return hasShortcut(index) ? `${name}（数字键 ${index + 1}）` : name
}

/**
 * 获取视点对应的数字快捷键字符。
 * @param index 视点序号下标
 */
function shortcutOf(index: number): string | undefined {
  return hasShortcut(index) ? String(index + 1) : undefined
}

const dropdownStyle = computed<Record<string, string> | undefined>(() =>
  props.mode === 'dropdown' &&
  props.dropdownWidth !== null &&
  props.dropdownWidth !== undefined
    ? { '--viewpoint-dropdown-width': `${props.dropdownWidth}px` }
    : undefined,
)

const selectDisplay = computed<DtSelectDisplay>(() => ({
  placeholder: isTourPosition.value ? '巡检视点' : '选择视点',
  menuWidth:
    props.menuWidth !== null && props.menuWidth !== undefined
      ? props.menuWidth
      : 'auto',
  ...(props.placement === undefined ? {} : { placement: props.placement }),
}))
</script>

<template>
  <div
    class="twin-viewpoints"
    :class="{
      'twin-viewpoints--dropdown': mode === 'dropdown',
      'twin-viewpoints--tour': isTourPosition,
    }"
    :style="dropdownStyle"
    data-test="twin-viewpoint-bar"
  >
    <DtSelect
      v-if="mode === 'dropdown'"
      :model-value="selected"
      :options="options"
      :display="selectDisplay"
      aria-label="视点切换"
      size="sm"
      @update:model-value="emit('pick', $event)"
    />
    <div v-else class="twin-viewpoints__panel">
      <p class="twin-viewpoints__caption">视点</p>
      <button
        v-for="(camera, index) in items"
        :key="camera.id"
        type="button"
        class="twin-viewpoints__btn"
        :class="{ 'twin-viewpoints__btn--now': camera.id === activeId }"
        :aria-pressed="camera.id === activeId"
        :aria-keyshortcuts="shortcutOf(index)"
        :title="titleOf(camera, index)"
        @click="emit('pick', camera.id)"
      >
        <span class="twin-viewpoints__index">{{ index + 1 }}</span>
        <span class="twin-viewpoints__name">{{ labelOf(camera, index) }}</span>
      </button>
    </div>
  </div>
</template>

<style scoped lang="scss">
.twin-viewpoints {
  position: absolute;
  top: var(--twin-top-inset, 12px);
  right: 12px;
  --viewpoint-width: 13rem;
  max-width: min(var(--viewpoint-width), calc(100% - 24px));

  &--dropdown {
    --viewpoint-width: var(--viewpoint-dropdown-width, 19rem);
    width: var(--viewpoint-width);
  }
  &--tour :deep(.dt-select__value.is-placeholder) {
    color: var(--text-secondary);
  }
  max-height: calc(100% - var(--twin-top-inset, 12px) - 12px);
  overflow-y: auto;
  .twin-scene:has(.twin-tools) & {
    max-width: min(var(--viewpoint-width), calc(44% - 12px));
  }

  &__panel {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 4px;
    background: var(--surface-overlay);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    box-shadow: var(--fx-shadow-modal);
    backdrop-filter: blur(6px);
  }

  &__caption {
    margin: 0;
    padding: 2px 6px 3px;
    color: var(--text-secondary);
    font-family: var(--font-display);
    font-size: 10px;
    line-height: 1;
    letter-spacing: 0.12em;
  }

  &__btn {
    display: flex;
    gap: 8px;
    align-items: center;
    padding: 3px 8px 3px 3px;
    color: var(--text-secondary);
    font-family: inherit;
    font-size: var(--ctl-fs-sm);
    line-height: 1;
    text-align: left;
    background: transparent;
    border: 1px solid transparent;
    border-radius: var(--radius-md);
    cursor: pointer;
    transition:
      background-color 0.18s ease,
      border-color 0.18s ease,
      color 0.18s ease;

    &:hover {
      color: var(--text-primary);
      background: var(--surface-raised);
    }

    &:focus-visible {
      outline: 2px solid rgba(var(--accent-primary-rgb), 0.6);
      outline-offset: 2px;
    }
  }

  &__btn--now {
    color: var(--text-title);
    background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
    border-color: color-mix(in srgb, var(--accent-primary) 55%, transparent);

    .twin-viewpoints__index {
      color: var(--text-on-emphasis);
      background: var(--accent-primary);
      box-shadow: 0 0 8px
        color-mix(in srgb, var(--accent-primary) 45%, transparent);
    }

    .twin-viewpoints__name {
      text-shadow: 0 0 8px var(--fx-glow-title);
    }
  }

  &__index {
    display: flex;
    flex: none;
    align-items: center;
    justify-content: center;
    width: 20px;
    height: 20px;
    color: var(--accent-on-surface);
    font-family: var(--font-display);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
    border-radius: var(--radius-sm);
  }

  &__name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
}
</style>
