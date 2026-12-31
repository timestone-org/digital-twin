<script setup lang="ts">
/** @fileoverview 属性过渡配置表单，支持选择过渡属性以及设置过渡时长与缓动函数。 */
import {
  TWIN_2D_TRANSITION_PROPS,
  normalizeTransition,
  sanitizeCssValue,
} from '@dt/twin2d'
import type { Twin2dTransition, Twin2dTransitionProp } from '@dt/twin2d'
import { DtCheckbox, DtInput, DtNumberInput } from '@dt/ui'
import { computed, ref, watch } from 'vue'

const props = defineProps<{ modelValue: Twin2dTransition | null }>()

const emit = defineEmits<{
  'update:modelValue': [Twin2dTransition | null]
  blur: []
}>()

const DEFAULT_EASING = 'ease' // 默认缓动函数

const DURATION_RANGE = { min: 1, max: 10_000, step: 10 } // 过渡时长取值范围

// 过渡属性显示文案
const PROP_LABELS: Readonly<Record<Twin2dTransitionProp, string>> = {
  transform: '位移缩放',
  opacity: '不透明度',
  background: '底色',
  'border-color': '边框色',
  'box-shadow': '阴影',
  filter: '滤镜',
}

const FIRST_PROP: Twin2dTransitionProp = 'opacity' // 首次启用时默认勾选的属性

const easing = ref(DEFAULT_EASING)

const focused = ref(false)

watch(
  () => props.modelValue?.easing ?? DEFAULT_EASING,
  (value) => {
    if (!focused.value) easing.value = value
  },
  { immediate: true },
)

/** 标记控件进入聚焦编辑状态。 */
function onFocusIn(): void {
  focused.value = true
}

/** 结束聚焦编辑状态并触发失焦事件。 */
function onFocusOut(): void {
  focused.value = false
  easing.value = props.modelValue?.easing ?? DEFAULT_EASING
  emit('blur')
}

const picked = computed<readonly Twin2dTransitionProp[]>(
  () => props.modelValue?.props ?? [],
)

/**
 * 判断指定属性是否已启用过渡。
 * @param prop 过渡属性名
 */
function has(prop: Twin2dTransitionProp): boolean {
  return picked.value.includes(prop)
}

/**
 * 计算切换单个属性后的有序过渡属性列表。
 * @param prop 目标过渡属性名
 * @param on 是否启用
 */
function nextProps(
  prop: Twin2dTransitionProp,
  on: boolean,
): Twin2dTransitionProp[] {
  return TWIN_2D_TRANSITION_PROPS.filter((item) =>
    item === prop ? on : has(item),
  )
}

/**
 * 更新过渡配置。
 * @param patch 待更新的过渡字段
 */
function write(patch: Partial<Twin2dTransition>): void {
  const base = props.modelValue ?? { props: [FIRST_PROP] }
  emit('update:modelValue', normalizeTransition({ ...base, ...patch }))
}

/**
 * 切换指定属性的过渡开关。
 * @param prop 目标过渡属性名
 * @param on 是否启用
 */
function toggle(prop: Twin2dTransitionProp, on: boolean): void {
  write({ props: nextProps(prop, on) })
}

/**
 * 更新缓动函数取值。
 * @param raw 输入的缓动表达式
 */
function onEasing(raw: string): void {
  easing.value = raw
  write({ easing: sanitizeCssValue(raw, DEFAULT_EASING) })
}
</script>

<template>
  <div class="flex flex-col gap-2" @focusin="onFocusIn" @focusout="onFocusOut">
    <div class="grid grid-cols-2 gap-1" role="group" aria-label="过渡属性">
      <DtCheckbox
        v-for="prop in TWIN_2D_TRANSITION_PROPS"
        :key="prop"
        :model-value="has(prop)"
        :label="PROP_LABELS[prop]"
        :data-test="`transition-prop-${prop}`"
        @update:model-value="toggle(prop, $event)"
      />
    </div>

    <p
      v-if="modelValue === null"
      class="text-xs text-text-disabled"
      data-test="transition-off-hint"
    >
      一档都没勾 = 不配过渡，属性变化立刻生效。
    </p>

    <div v-else class="grid grid-cols-2 gap-1.5">
      <DtNumberInput
        :model-value="modelValue.durationMs"
        :range="DURATION_RANGE"
        label="时长"
        unit="ms"
        size="sm"
        :steppers="false"
        data-test="transition-duration"
        @update:model-value="write({ durationMs: $event ?? 0 })"
      />
      <DtInput
        :model-value="easing"
        label="缓动"
        placeholder="ease / cubic-bezier(…)"
        size="sm"
        data-test="transition-easing"
        @update:model-value="onEasing"
      />
    </div>
  </div>
</template>
