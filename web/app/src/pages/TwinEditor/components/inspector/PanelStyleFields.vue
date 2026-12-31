<script setup lang="ts">
/** @fileoverview 信息牌外观配置表单，用于切换预设风格、配色、尺寸版式与装饰动效。 */
import {
  TWIN_PANEL_DENSITIES,
  TWIN_PANEL_VARIANTS,
  type TwinPanelDensity,
  type TwinPanelStyle,
  type TwinPanelVariant,
} from '@dt/twin-config'
import {
  DtButton,
  DtColorInput,
  DtField,
  DtNumberInput,
  DtSegmented,
  DtSelect,
  DtSlider,
  DtSwitch,
  DtTooltip,
  toCssColor,
} from '@dt/ui'
import { computed } from 'vue'

import {
  TWIN_PANEL_PRESETS,
  matchedPanelPreset,
  type TwinPanelPreset,
} from '../../scripts/panelPresets'
import InspectorSection from '../fields/InspectorSection.vue'

const props = defineProps<{
  modelValue: TwinPanelStyle
  variantOptions: readonly { value: string; label: string }[]
  /** 关闭宽度自适应时的默认宽度。 */
  fixedWidth: number
}>()

const emit = defineEmits<{ 'update:modelValue': [style: TwinPanelStyle] }>()

const WIDTH_RANGE = { min: 1, max: 1200, step: 10 } // 卡片宽度允许范围
const HEIGHT_RANGE = { min: 1, max: 1200, step: 10 } // 卡片最小高度允许范围
const COLUMN_RANGE = { min: 1, max: 4, step: 1 } // 字段列数允许范围
const FONT_RANGE = { min: 0.5, max: 3, step: 0.05 } // 字号缩放允许范围
const SCALE_RANGE = { min: 0.1, max: 5, step: 0.1 } // 卡片整体缩放允许范围

const FIXED_HEIGHT = 150 // 关闭高度自适应时的默认最小高度

// 版式密度显示文案
const DENSITY_LABELS: Readonly<Record<TwinPanelDensity, string>> = {
  compact: '紧凑',
  normal: '标准',
  loose: '宽松',
}
const densityOptions = TWIN_PANEL_DENSITIES.map((value) => ({
  value,
  label: DENSITY_LABELS[value],
}))

const autoWidth = computed(() => props.modelValue.width === 0)
const autoHeight = computed(() => props.modelValue.height === 0)

/** 当前样式匹配的预设标识，未匹配时为 null。 */
const activePreset = computed(() => matchedPanelPreset(props.modelValue))

/**
 * 更新信息牌外观样式字段。
 * @param patch 待更新的样式字段
 */
function writeStyle(patch: Partial<TwinPanelStyle>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 应用指定的信息牌风格预设。
 * @param preset 目标风格预设
 */
function applyPreset(preset: TwinPanelPreset): void {
  writeStyle(preset.patch)
}

/**
 * 在候选联合值列表中匹配目标字符串。
 * @param list 合法枚举值列表
 * @param value 待匹配字符串
 */
function pickOf<T extends string>(list: readonly T[], value: string): T | null {
  return list.find((item) => item === value) ?? null
}

/**
 * 切换卡片边框变体。
 * @param next 选中的变体标识
 */
function writeVariant(next: string): void {
  const variant: TwinPanelVariant | null = pickOf(TWIN_PANEL_VARIANTS, next)
  if (variant !== null) writeStyle({ variant })
}

/**
 * 切换版式密度。
 * @param next 选中的密度标识
 */
function writeDensity(next: string): void {
  const density: TwinPanelDensity | null = pickOf(TWIN_PANEL_DENSITIES, next)
  if (density !== null) writeStyle({ density })
}

/**
 * 切换卡片宽度是否按内容自适应。
 * @param auto 是否启用宽度自适应
 */
function toggleAutoWidth(auto: boolean): void {
  writeStyle({ width: auto ? 0 : props.fixedWidth })
}

/**
 * 切换卡片高度是否按内容自适应。
 * @param auto 是否启用高度自适应
 */
function toggleAutoHeight(auto: boolean): void {
  writeStyle({ height: auto ? 0 : FIXED_HEIGHT })
}
</script>

<template>
  <InspectorSection title="卡片风格">
    <p class="panel-presets__caption">预设统一设置边框、装饰与动效。</p>
    <div
      class="panel-presets"
      :style="{
        '--sample-accent': toCssColor(modelValue.accent),
        '--sample-bg': modelValue.background
          ? toCssColor(modelValue.background)
          : undefined,
      }"
      role="group"
      aria-label="信息牌风格预设"
    >
      <DtTooltip
        v-for="preset in TWIN_PANEL_PRESETS"
        :key="preset.id"
        v-slot="{ describedby }"
        :content="preset.hint"
      >
        <DtButton
          size="sm"
          class="panel-presets__button"
          block
          :pressed="activePreset === preset.id"
          :aria-describedby="describedby"
          :data-test="`panel-preset-${preset.id}`"
          @click="applyPreset(preset)"
        >
          <span
            class="panel-presets__sample twin-panel"
            :class="`twin-panel--${preset.patch.variant}`"
            aria-hidden="true"
          >
            <span class="twin-panel__shell" />
            <span v-if="preset.patch.grid" class="twin-panel__grid" />
            <span v-if="preset.patch.corners" class="twin-panel__corners" />
            <span class="twin-panel__head"><i /></span>
            <span class="panel-presets__readout" />
          </span>
          {{ preset.label }}
        </DtButton>
      </DtTooltip>
    </div>
    <DtSelect
      :model-value="modelValue.variant"
      :options="variantOptions"
      label="边框变体"
      aria-label="边框变体"
      hint="单独调整卡片边框"
      size="sm"
      @update:model-value="writeVariant"
    />
  </InspectorSection>

  <InspectorSection title="卡片配色">
    <DtColorInput
      :model-value="modelValue.accent"
      label="主题色"
      size="sm"
      @update:model-value="writeStyle({ accent: $event })"
    />
    <DtColorInput
      :model-value="modelValue.background"
      label="背景色"
      hint="留空时使用当前风格的默认背景"
      size="sm"
      @update:model-value="writeStyle({ background: $event })"
    />
    <DtButton
      v-if="modelValue.background !== ''"
      variant="soft"
      size="sm"
      @click="writeStyle({ background: '' })"
    >
      恢复默认背景
    </DtButton>
  </InspectorSection>

  <InspectorSection title="尺寸与版式">
    <DtSlider
      :model-value="modelValue.columns"
      :range="COLUMN_RANGE"
      label="字段列数"
      hint="趋势线和柱状图独占一行，其他字段按列排列"
      size="sm"
      show-value
      @update:model-value="writeStyle({ columns: $event })"
    />

    <DtSwitch
      :model-value="autoWidth"
      label="宽度按内容自适应"
      size="sm"
      @update:model-value="toggleAutoWidth"
    />
    <DtNumberInput
      v-if="!autoWidth"
      :model-value="modelValue.width"
      :range="WIDTH_RANGE"
      label="卡片宽度 px"
      aria-label="卡片宽度"
      size="sm"
      :steppers="false"
      @update:model-value="writeStyle({ width: $event ?? 0 })"
    />

    <DtSwitch
      :model-value="autoHeight"
      label="高度按内容自适应"
      size="sm"
      @update:model-value="toggleAutoHeight"
    />
    <DtNumberInput
      v-if="!autoHeight"
      :model-value="modelValue.height"
      :range="HEIGHT_RANGE"
      label="卡片最小高度 px"
      hint="内容超出最小高度时自动扩展"
      aria-label="卡片最小高度"
      size="sm"
      :steppers="false"
      @update:model-value="writeStyle({ height: $event ?? 0 })"
    />

    <DtField label="版式密度" size="sm">
      <DtSegmented
        :model-value="modelValue.density"
        :options="densityOptions"
        aria-label="版式密度"
        size="sm"
        block
        @update:model-value="writeDensity"
      />
    </DtField>

    <DtSlider
      :model-value="modelValue.fontScale"
      :range="FONT_RANGE"
      label="字号缩放"
      size="sm"
      show-value
      @update:model-value="writeStyle({ fontScale: $event })"
    />

    <DtSlider
      :model-value="modelValue.scale"
      :range="SCALE_RANGE"
      label="整体大小"
      hint="1 为根据模型尺寸计算的默认比例"
      size="sm"
      show-value
      @update:model-value="writeStyle({ scale: $event })"
    />
  </InspectorSection>

  <InspectorSection title="装饰与动效">
    <DtSwitch
      :model-value="modelValue.grid"
      label="底纹网格"
      size="sm"
      @update:model-value="writeStyle({ grid: $event })"
    />
    <DtSwitch
      :model-value="modelValue.scan"
      label="横扫光带"
      size="sm"
      @update:model-value="writeStyle({ scan: $event })"
    />
    <DtSwitch
      :model-value="modelValue.corners"
      label="四角括号"
      size="sm"
      @update:model-value="writeStyle({ corners: $event })"
    />
    <DtSwitch
      :model-value="modelValue.animate"
      label="入场动画"
      size="sm"
      @update:model-value="writeStyle({ animate: $event })"
    />
    <DtSwitch
      :model-value="modelValue.pulse"
      label="锚点光环脉冲"
      size="sm"
      @update:model-value="writeStyle({ pulse: $event })"
    />
  </InspectorSection>
</template>

<style scoped lang="scss">
.panel-presets__caption {
  margin: 0;
  font-size: var(--font-size-caption);
  color: var(--text-secondary);
}

.panel-presets {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 5rem), 1fr));
  gap: 0.375rem;

  &__button.dt-btn {
    min-width: 0;
    height: auto;
    padding: 0.375rem 0.25rem;
    border: 1px solid var(--border-subtle);
    &[aria-pressed='true'] {
      border-color: var(--border-focus);
    }
    :deep(.dt-btn__label) {
      width: 100%;
    }
  }

  &__sample.twin-panel {
    --tp-accent: var(--sample-accent);
    --tp-bg: var(--sample-bg, var(--surface-overlay));
    --tp-gap: 2px;
    width: min(100%, 4.5rem);
    min-width: 0;
    height: 1.55rem;
    gap: 3px;
    margin: 0 auto 0.375rem;
    padding: 3px 7px;
    overflow: hidden;
    .twin-panel__head {
      padding: 1px;
    }
    i,
    .panel-presets__readout {
      display: block;
      width: 47%;
      height: 3px;
      background: var(--tp-accent);
    }
    .panel-presets__readout {
      width: 72%;
      height: 2px;
      background: var(--text-secondary);
    }
  }
}
</style>
