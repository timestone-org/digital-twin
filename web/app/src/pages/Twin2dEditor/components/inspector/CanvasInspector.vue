<script setup lang="ts">
/** @fileoverview 画布检查器，用于配置画布尺寸、网格、底图及铺法与底纹样式。 */
import {
  TWIN_2D_BACKGROUND_FITS,
  TWIN_2D_MAX_GRID,
  TWIN_2D_MIN_CANVAS_SIZE,
  TWIN_2D_MIN_GRID,
  TWIN_2D_PATTERNS,
} from '@dt/twin2d'
import type {
  Twin2dBackgroundFit,
  Twin2dCanvas,
  Twin2dConfig,
  Twin2dPattern,
} from '@dt/twin2d'
import { DtInput, DtNumberInput, DtSegmented, DtSwitch } from '@dt/ui'
import { computed } from 'vue'

import { enumOptions, fieldsChanged } from '../../scripts/inspectorFields'
import ColorField from '../fields/ColorField.vue'
import Twin2dAssetPicker from '../fields/Twin2dAssetPicker.vue'

const props = defineProps<{
  /** 当前画布所属的完整配置。 */
  config: Twin2dConfig
}>()

const emit = defineEmits<{
  /** 提交一次性配置变更。 */
  change: [config: Twin2dConfig]
  /** 提交可合并的连续配置变更。 */
  merge: [config: Twin2dConfig, key: string]
  /** 结束当前连续输入合并段。 */
  endMerge: []
}>()

// 底图铺法显示文案
const FIT_LABELS: Readonly<Record<Twin2dBackgroundFit, string>> = {
  cover: '覆盖',
  contain: '完整',
  stretch: '拉伸',
  tile: '平铺',
}

// 底纹图案显示文案
const PATTERN_LABELS: Readonly<Record<Twin2dPattern, string>> = {
  none: '无',
  weave: '编织',
  dots: '点阵',
  lines: '斜线',
}

// 底图铺法选项
const FIT_OPTIONS = enumOptions(TWIN_2D_BACKGROUND_FITS, FIT_LABELS)
// 底纹图案选项
const PATTERN_OPTIONS = enumOptions(TWIN_2D_PATTERNS, PATTERN_LABELS)

const SIZE_RANGE = { min: TWIN_2D_MIN_CANVAS_SIZE, step: 10 } // 画布尺寸最小值与步长
// 网格步长取值范围
const GRID_RANGE = {
  min: TWIN_2D_MIN_GRID,
  max: TWIN_2D_MAX_GRID,
  step: 1,
  precision: 0,
}
const GAP_RANGE = { min: TWIN_2D_MIN_GRID, max: TWIN_2D_MAX_GRID, step: 1 } // 底纹间距取值范围
const PATTERN_WIDTH_RANGE = { min: 0.5, max: 20, step: 0.5 } // 底纹线宽取值范围

const canvas = computed<Twin2dCanvas>(() => props.config.canvas)
const hasBackground = computed(() => canvas.value.background !== '')
const hasPattern = computed(() => canvas.value.pattern !== 'none')

/**
 * 判断补丁是否包含与当前画布不同的字段。
 * @param patch 待更新的画布字段
 */
function changed(patch: Partial<Twin2dCanvas>): boolean {
  return fieldsChanged({ ...canvas.value }, { ...patch })
}

/**
 * 生成应用画布补丁后的完整配置。
 * @param patch 待更新的画布字段
 */
function patched(patch: Partial<Twin2dCanvas>): Twin2dConfig {
  return { ...props.config, canvas: { ...canvas.value, ...patch } }
}

/**
 * 提交一次性画布配置变更。
 * @param patch 待更新的画布字段
 */
function write(patch: Partial<Twin2dCanvas>): void {
  if (changed(patch)) emit('change', patched(patch))
}

/**
 * 提交可合并的连续画布配置变更。
 * @param patch 待更新的画布字段
 * @param field 变更字段标识
 */
function writeMerged(patch: Partial<Twin2dCanvas>, field: string): void {
  if (changed(patch)) emit('merge', patched(patch), `canvas:${field}`)
}

/** 结束当前连续输入合并段。 */
function endMerge(): void {
  emit('endMerge')
}

/**
 * 更新底图铺法。
 * @param next 目标铺法
 */
function writeFit(next: string): void {
  const found = TWIN_2D_BACKGROUND_FITS.find((item) => item === next)
  if (found !== undefined) write({ backgroundFit: found })
}

/**
 * 更新底纹图案类型。
 * @param next 目标图案类型
 */
function writePattern(next: string): void {
  const found = TWIN_2D_PATTERNS.find((item) => item === next)
  if (found !== undefined) write({ pattern: found })
}

/**
 * 更新网格步长。
 * @param next 新网格步长
 */
function writeGrid(next: number | undefined): void {
  writeMerged({ grid: next ?? TWIN_2D_MIN_GRID }, 'grid')
}
</script>

<template>
  <div
    class="flex flex-col gap-4"
    data-test="canvas-inspector"
    @focusout="endMerge"
  >
    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">尺寸</h3>
      <div class="grid grid-cols-2 gap-1.5">
        <DtNumberInput
          :model-value="canvas.width"
          :range="SIZE_RANGE"
          label="宽"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="canvas-width"
          @update:model-value="
            writeMerged({ width: $event ?? TWIN_2D_MIN_CANVAS_SIZE }, 'width')
          "
        />
        <DtNumberInput
          :model-value="canvas.height"
          :range="SIZE_RANGE"
          label="高"
          unit="px"
          size="sm"
          :steppers="false"
          data-test="canvas-height"
          @update:model-value="
            writeMerged({ height: $event ?? TWIN_2D_MIN_CANVAS_SIZE }, 'height')
          "
        />
      </div>
      <p class="text-xs text-text-disabled" data-test="canvas-size-hint">
        这是这张图自己的坐标系，与大屏分辨率无关：上到大屏后整张图等比缩放贴进模块的
        矩形。想让这里的一像素就是大屏上的一像素，用顶栏那枚标尺按钮按格子对齐一次。
      </p>
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">网格</h3>
      <DtSwitch
        :model-value="canvas.showGrid"
        label="显示网格"
        size="sm"
        data-test="canvas-show-grid"
        @update:model-value="write({ showGrid: $event })"
      />
      <DtNumberInput
        :model-value="canvas.grid"
        :range="GRID_RANGE"
        label="网格步长"
        unit="px"
        size="sm"
        :steppers="false"
        data-test="canvas-grid"
        @update:model-value="writeGrid"
      />
      <p class="text-xs text-text-disabled">
        网格间距同时决定吸附步长。隐藏网格不影响吸附功能。
      </p>
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">底图</h3>
      <DtInput
        :model-value="canvas.background"
        label="底图"
        placeholder="asset:… / https://… / data:… / CSS 简写"
        size="sm"
        data-test="canvas-background"
        @update:model-value="writeMerged({ background: $event }, 'background')"
      />
      <Twin2dAssetPicker
        :current="canvas.background"
        kind="image"
        @pick="write({ background: $event })"
      />
      <p class="text-xs text-text-disabled">
        四种写法：素材库的 asset:编号、图片网址、data: 内联图，或一段 CSS
        background
        简写（渐变写在这里）。前三种是图片，下面那档铺法对它们生效；CSS
        简写自带铺法。
      </p>
      <DtSegmented
        v-if="hasBackground"
        :model-value="canvas.backgroundFit"
        :options="FIT_OPTIONS"
        aria-label="底图铺法"
        block
        data-test="canvas-background-fit"
        @update:model-value="writeFit"
      />
    </section>

    <section class="flex flex-col gap-2">
      <h3 class="text-xs font-medium text-text-secondary">底纹</h3>
      <DtSegmented
        :model-value="canvas.pattern"
        :options="PATTERN_OPTIONS"
        aria-label="底纹图案"
        block
        data-test="canvas-pattern"
        @update:model-value="writePattern"
      />
      <template v-if="hasPattern">
        <ColorField
          :model-value="canvas.patternColor"
          label="底纹颜色"
          hint="留空 = 一层很淡的强调色"
          @update:model-value="
            writeMerged({ patternColor: $event }, 'patternColor')
          "
          @blur="endMerge"
        />
        <div class="grid grid-cols-2 gap-1.5">
          <DtNumberInput
            :model-value="canvas.patternGap"
            :range="GAP_RANGE"
            label="间距"
            unit="px"
            size="sm"
            :steppers="false"
            data-test="canvas-pattern-gap"
            @update:model-value="
              writeMerged({ patternGap: $event ?? TWIN_2D_MIN_GRID }, 'gap')
            "
          />
          <DtNumberInput
            :model-value="canvas.patternWidth"
            :range="PATTERN_WIDTH_RANGE"
            label="线宽"
            unit="px"
            size="sm"
            :steppers="false"
            data-test="canvas-pattern-width"
            @update:model-value="
              writeMerged({ patternWidth: $event ?? 1 }, 'patternWidth')
            "
          />
        </div>
      </template>
    </section>
  </div>
</template>
