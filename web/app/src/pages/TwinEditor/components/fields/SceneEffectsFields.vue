<script setup lang="ts">
/**
 * @fileoverview 场景特效配置组件，覆盖星空、底座与光柱三类独立可叠加特效的参数编辑。
 */
import {
  TWIN_LIGHT_COLUMN_MODES,
  TWIN_LIGHT_COLUMN_RISES,
  TWIN_PEDESTAL_REFLECTIONS,
  type TwinLightColumn,
  type TwinLightColumnMode,
  type TwinLightColumnRise,
  type TwinPedestal,
  type TwinPedestalReflection,
  type TwinSceneEffects,
  type TwinStarfield,
} from '@dt/twin-config'
import { DtColorInput, DtSegmented, DtSelect, DtSlider, DtSwitch } from '@dt/ui'

import InspectorSection from './InspectorSection.vue'

const props = defineProps<{ modelValue: TwinSceneEffects }>()

const emit = defineEmits<{ 'update:modelValue': [TwinSceneEffects] }>()

const SCALE_RANGE = { min: 0, max: 2, step: 0.05 } as const // 强度与密度倍率范围
const RADIUS_RANGE = { min: 0.5, max: 8, step: 0.05 } as const // 底座占地半径倍率范围
const HEIGHT_RANGE = { min: 0.2, max: 4, step: 0.05 } as const // 光柱高度倍率范围

// 底座反射模式文案映射
const REFLECTION_LABELS: Readonly<Record<TwinPedestalReflection, string>> = {
  none: '不反射',
  soft: '柔和',
  mirror: '镜面',
}
// 光柱模式文案映射
const MODE_LABELS: Readonly<Record<TwinLightColumnMode, string>> = {
  beam: '细光柱',
  dome: '能量罩',
}
// 光柱上升方式文案映射
const RISE_LABELS: Readonly<Record<TwinLightColumnRise, string>> = {
  loop: '循环扫描',
  once: '入场一次',
}

const reflectionOptions = TWIN_PEDESTAL_REFLECTIONS.map((value) => ({
  value,
  label: REFLECTION_LABELS[value],
}))
const modeOptions = TWIN_LIGHT_COLUMN_MODES.map((value) => ({
  value,
  label: MODE_LABELS[value],
}))
const riseOptions = TWIN_LIGHT_COLUMN_RISES.map((value) => ({
  value,
  label: RISE_LABELS[value],
}))

/**
 * 更新星空特效配置的局部字段。
 * @param patch 需要合并的星空配置字段
 */
function writeStarfield(patch: Partial<TwinStarfield>): void {
  const starfield = { ...props.modelValue.starfield, ...patch }
  emit('update:modelValue', { ...props.modelValue, starfield })
}

/**
 * 更新底座特效配置的局部字段。
 * @param patch 需要合并的底座配置字段
 */
function writePedestal(patch: Partial<TwinPedestal>): void {
  const pedestal = { ...props.modelValue.pedestal, ...patch }
  emit('update:modelValue', { ...props.modelValue, pedestal })
}

/**
 * 更新光柱特效配置的局部字段。
 * @param patch 需要合并的光柱配置字段
 */
function writeLightColumn(patch: Partial<TwinLightColumn>): void {
  const lightColumn = { ...props.modelValue.lightColumn, ...patch }
  emit('update:modelValue', { ...props.modelValue, lightColumn })
}

/**
 * 更新底座反射模式。
 * @param next 选中的反射模式标识
 */
function writeReflection(next: string): void {
  const reflection = TWIN_PEDESTAL_REFLECTIONS.find((item) => item === next)
  if (reflection !== undefined) writePedestal({ reflection })
}

/**
 * 更新光柱形态模式。
 * @param next 选中的光柱模式标识
 */
function writeMode(next: string): void {
  const mode = TWIN_LIGHT_COLUMN_MODES.find((item) => item === next)
  if (mode !== undefined) writeLightColumn({ mode })
}

/**
 * 更新光柱上升扫描方式。
 * @param next 选中的上升方式标识
 */
function writeRise(next: string): void {
  const rise = TWIN_LIGHT_COLUMN_RISES.find((item) => item === next)
  if (rise !== undefined) writeLightColumn({ rise })
}
</script>

<template>
  <InspectorSection title="星空">
    <DtSwitch
      :model-value="modelValue.starfield.enabled"
      label="启用星空"
      size="sm"
      @update:model-value="writeStarfield({ enabled: $event })"
    />
    <template v-if="modelValue.starfield.enabled">
      <DtSlider
        :model-value="modelValue.starfield.density"
        :range="SCALE_RANGE"
        label="星点密度"
        size="sm"
        show-value
        @update:model-value="writeStarfield({ density: $event })"
      />
      <DtSlider
        :model-value="modelValue.starfield.speed"
        :range="SCALE_RANGE"
        label="旋转速度"
        hint="0 = 不转"
        size="sm"
        show-value
        @update:model-value="writeStarfield({ speed: $event })"
      />
      <DtSwitch
        :model-value="modelValue.starfield.nebula"
        label="星云辉光背景"
        size="sm"
        @update:model-value="writeStarfield({ nebula: $event })"
      />
    </template>
  </InspectorSection>

  <InspectorSection title="底座">
    <DtSwitch
      :model-value="modelValue.pedestal.enabled"
      label="启用底座"
      size="sm"
      @update:model-value="writePedestal({ enabled: $event })"
    />
    <template v-if="modelValue.pedestal.enabled">
      <DtColorInput
        :model-value="modelValue.pedestal.color"
        label="主题色"
        size="sm"
        @update:model-value="writePedestal({ color: $event })"
      />
      <DtSwitch
        :model-value="modelValue.pedestal.ring"
        label="发光圆环"
        size="sm"
        @update:model-value="writePedestal({ ring: $event })"
      />
      <DtSwitch
        :model-value="modelValue.pedestal.grid"
        label="网格地平线"
        size="sm"
        @update:model-value="writePedestal({ grid: $event })"
      />
      <DtSwitch
        :model-value="modelValue.pedestal.gradientGround"
        label="径向渐变地面"
        size="sm"
        @update:model-value="writePedestal({ gradientGround: $event })"
      />
      <DtSwitch
        :model-value="modelValue.pedestal.contactShadow"
        label="柔和接触阴影"
        size="sm"
        @update:model-value="writePedestal({ contactShadow: $event })"
      />
      <DtSelect
        :model-value="modelValue.pedestal.reflection"
        :options="reflectionOptions"
        label="反射"
        size="sm"
        @update:model-value="writeReflection"
      />
      <DtSlider
        :model-value="modelValue.pedestal.radius"
        :range="RADIUS_RANGE"
        label="占地半径"
        hint="相对模型底面的倍数"
        size="sm"
        show-value
        @update:model-value="writePedestal({ radius: $event })"
      />
    </template>
  </InspectorSection>

  <InspectorSection title="光柱">
    <DtSwitch
      :model-value="modelValue.lightColumn.enabled"
      label="启用光柱"
      size="sm"
      @update:model-value="writeLightColumn({ enabled: $event })"
    />
    <template v-if="modelValue.lightColumn.enabled">
      <DtSegmented
        :model-value="modelValue.lightColumn.mode"
        :options="modeOptions"
        aria-label="光柱模式"
        size="sm"
        block
        @update:model-value="writeMode"
      />
      <DtColorInput
        :model-value="modelValue.lightColumn.color"
        label="颜色"
        size="sm"
        @update:model-value="writeLightColumn({ color: $event })"
      />
      <DtSlider
        :model-value="modelValue.lightColumn.intensity"
        :range="SCALE_RANGE"
        label="强度"
        size="sm"
        show-value
        @update:model-value="writeLightColumn({ intensity: $event })"
      />
      <DtSlider
        :model-value="modelValue.lightColumn.speed"
        :range="SCALE_RANGE"
        label="速度"
        size="sm"
        show-value
        @update:model-value="writeLightColumn({ speed: $event })"
      />
      <DtSlider
        :model-value="modelValue.lightColumn.height"
        :range="HEIGHT_RANGE"
        label="高度"
        hint="相对模型高度的倍数"
        size="sm"
        show-value
        @update:model-value="writeLightColumn({ height: $event })"
      />
      <DtSegmented
        :model-value="modelValue.lightColumn.rise"
        :options="riseOptions"
        aria-label="上升扫描"
        size="sm"
        block
        @update:model-value="writeRise"
      />
    </template>
  </InspectorSection>
</template>
