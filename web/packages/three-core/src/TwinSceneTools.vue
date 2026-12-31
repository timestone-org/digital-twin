<script setup lang="ts">
/** @fileoverview 场景工具面板，提供搜索定位、初始视角、截图、测量、图例与剖切。 */
import { formatMeasureDistance, type TwinSearchHit } from '@dt/twin-config'
import {
  DtButton,
  DtDisclosure,
  DtIcon,
  DtIconButton,
  DtInput,
  DtSelect,
  DtSlider,
} from '@dt/ui'
import { computed, inject, ref, watch } from 'vue'

import { SCENE_TOOLS_KEY } from './useSceneTools'

const props = defineProps<{ ready: boolean; collapsed?: boolean }>()
const emit = defineEmits<{ restore: [] }>()
const tools = inject(SCENE_TOOLS_KEY)
if (tools === undefined) throw new Error('场景工具需要场景宿主')
const {
  query,
  clipAxis,
  clipRatio,
  legendOpen,
  hits,
  total,
  locate,
  screenshot,
} = tools
const feedback = ref('')
const exporting = ref(false)
const exportError = ref('')

/** 导出当前场景画面为 PNG 图片。 */
async function exportPng(): Promise<void> {
  if (exporting.value) return
  exporting.value = true
  exportError.value = ''
  try {
    await screenshot()
  } catch (error) {
    exportError.value =
      error instanceof Error ? `截图失败：${error.message}` : '截图失败，请重试'
  } finally {
    exporting.value = false
  }
}

// 剖切轴选项
const AXIS_OPTIONS = [
  { value: 'none', label: '不剖切' },
  { value: 'x', label: 'X 轴' },
  { value: 'y', label: 'Y 轴' },
  { value: 'z', label: 'Z 轴' },
] as const
const CLIP_RANGE = { min: 0, max: 1, step: 0.01 } // 剖切位置滑块范围

const hidden = computed(() => total.value - hits.value.length)
const measureText = computed(() => {
  if (tools.pointCount.value === 0) return '点击模型表面设置起点'
  if (tools.pointCount.value === 1) return '已选起点，点击模型表面设置终点'
  return `直线距离 ${formatMeasureDistance(tools.measured.value)}，再点一次开始新测量`
})

/**
 * 定位到选中的搜索结果并在失败时给出提示。
 * @param hit 选中的搜索命中项
 */
function selectHit(hit: TwinSearchHit | undefined): void {
  if (hit === undefined) return
  if (locate(hit)) {
    query.value = ''
  } else {
    feedback.value = `“${hit.label}”没有可定位的模型几何`
  }
}

/**
 * 更新当前剖切轴设置。
 * @param value 目标剖切轴标识
 */
function onAxis(value: string): void {
  const axis = AXIS_OPTIONS.find((item) => item.value === value)
  if (axis !== undefined) clipAxis.value = axis.value
}

watch([query, () => props.ready], () => {
  feedback.value = ''
})
</script>

<template>
  <DtDisclosure
    title="场景工具"
    :default-open="!collapsed"
    class="twin-tools"
    data-test="twin-scene-tools"
    data-dashboard-control-corner="top-left"
    @update:open="
      (open) => {
        if (!open && tools.measuring.value) tools.toggleMeasure()
      }
    "
  >
    <div class="twin-tools__search">
      <DtInput
        v-model="query"
        type="search"
        size="sm"
        aria-label="场景内搜索"
        placeholder="搜索部件或模型节点"
        :disabled="!ready"
        @enter="selectHit(hits[0])"
        @keydown.esc="query = ''"
      >
        <template #leading><DtIcon name="search" :size="14" /></template>
      </DtInput>
      <ul
        v-if="hits.length > 0 && ready"
        class="twin-tools__list"
        aria-label="场景搜索结果"
      >
        <li v-for="hit in hits" :key="`${hit.kind}:${hit.id}`">
          <DtButton
            variant="ghost"
            size="sm"
            block
            class="twin-tools__hit"
            @click="selectHit(hit)"
          >
            <span class="twin-tools__kind">{{
              hit.kind === 'part' ? '部件' : '节点'
            }}</span>
            <span class="twin-tools__label" :title="hit.label">{{
              hit.label
            }}</span>
          </DtButton>
        </li>
        <li v-if="hidden > 0" class="twin-tools__note">
          另有 {{ hidden }} 项，输入更多文字可缩小范围
        </li>
      </ul>
      <p
        v-if="feedback || (ready && query.trim() && hits.length === 0)"
        role="status"
        class="twin-tools__note"
      >
        {{ feedback || '没有匹配的部件或节点' }}
      </p>
    </div>
    <div class="twin-tools__row">
      <DtSelect
        :model-value="clipAxis"
        :options="AXIS_OPTIONS"
        aria-label="剖切轴"
        size="sm"
        class="twin-tools__axis"
        @update:model-value="onAxis"
      />
      <DtIconButton
        icon="home"
        label="初始视角"
        tooltip="回到场景打开时的视角"
        :disabled="!ready"
        @click="emit('restore')"
      />
      <DtIconButton
        icon="ruler"
        label="两点测量"
        tooltip="在模型表面选取起点和终点"
        :variant="tools.measuring.value ? 'solid' : 'ghost'"
        :pressed="tools.measuring.value"
        :disabled="!ready"
        @click="tools.toggleMeasure()"
      />
      <DtIconButton
        v-if="tools.legend.value.length > 0"
        icon="palette"
        label="颜色图例"
        :variant="legendOpen ? 'solid' : 'ghost'"
        :pressed="legendOpen"
        @click="legendOpen = !legendOpen"
      />
      <DtIconButton
        icon="download"
        label="截图导出"
        tooltip="导出模型、标注和信息牌为 PNG"
        :loading="exporting"
        :disabled="!ready"
        @click="exportPng"
      />
    </div>
    <p v-if="exportError" role="alert" class="twin-tools__note">
      {{ exportError }}
    </p>
    <DtSlider
      v-if="clipAxis !== 'none'"
      v-model="clipRatio"
      :range="CLIP_RANGE"
      label="剖切位置"
      size="sm"
    />
    <p v-if="tools.measuring.value" role="status" class="twin-tools__note">
      {{ measureText }}
    </p>
    <dl
      v-if="legendOpen && tools.legend.value.length"
      class="twin-tools__legend"
    >
      <div
        v-for="entry in tools.legend.value"
        :key="`${entry.group}:${entry.label}:${entry.color}`"
        class="twin-tools__legend-row"
      >
        <dt
          class="twin-tools__swatch"
          :style="{
            background:
              entry.token === null
                ? entry.color
                : `var(${entry.token}, ${entry.color})`,
          }"
        />
        <dd class="twin-tools__legend-label">
          {{ entry.group }} · {{ entry.label }}
        </dd>
      </div>
    </dl>
  </DtDisclosure>
</template>

<style scoped lang="scss">
.twin-tools {
  position: absolute;
  top: var(--twin-top-inset, 12px);
  left: 12px;
  width: max-content;
  max-width: calc(100% - 24px);
  max-height: calc(100% - var(--twin-top-inset, 12px) - 12px);
  overflow: auto;
  color: var(--text-secondary);
  background: var(--surface-overlay);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--fx-shadow-modal);
  backdrop-filter: blur(8px);

  &[open] {
    width: min(16.75rem, calc(100% - 24px));
  }
  .twin-scene:has(.twin-viewpoints) & {
    max-width: calc(56% - 16px);
  }
  .twin-scene:has(.twin-structure) & {
    max-height: calc(
      60% - var(--twin-top-inset, 12px) - var(--twin-bottom-inset, 12px)
    );
  }
  :deep(.dt-disclosure__body) {
    gap: 6px;
    padding: 0 8px 8px;
  }
  :deep(.dt-disclosure__summary) {
    gap: 8px;
    padding: 6px 10px;
  }

  &__row,
  &__legend-row {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  &__row {
    flex-wrap: wrap;
  }
  &__axis {
    flex: 1 0 6rem;
  }
  &__list,
  &__legend {
    margin: 0;
    padding: 0;
    max-height: 9rem;
    overflow-y: auto;
    list-style: none;
  }
  &__hit {
    justify-content: flex-start;
    gap: 6px;
  }
  &__kind {
    flex: none;
    color: var(--accent-on-surface);
  }
  &__label {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }
  &__note,
  &__legend-label {
    margin: 0;
    padding: 3px 4px;
    font-size: var(--font-size-caption);
    overflow-wrap: anywhere;
  }
  &__swatch {
    flex: none;
    width: 10px;
    height: 10px;
    border-radius: var(--radius-sm);
  }
}
</style>
