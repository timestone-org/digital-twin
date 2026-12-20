<script setup lang="ts">
/**
 * @fileoverview 图元通用基础属性编辑表单，涵盖摆位、尺寸限制、层级、显隐、指针事件、变换、渲染条件与动效配置。
 */
import {
  TWIN_2D_ANIM_KINDS,
  TWIN_2D_POINTER_EVENTS,
  sanitizeCssValue,
} from '@dt/twin2d'
import type {
  Twin2dAnimKind,
  Twin2dCondition,
  Twin2dLen,
  Twin2dPlacement,
  Twin2dPointerEvents,
  Twin2dPrimBase,
  Twin2dSlot,
  Twin2dTransition,
} from '@dt/twin2d'
import {
  DtCheckbox,
  DtDisclosure,
  DtInput,
  DtNumberInput,
  DtSelect,
} from '@dt/ui'
import { computed, ref, watch } from 'vue'

import {
  TWIN_2D_UNIT_RANGE,
  enumOptions,
} from '../../../scripts/inspectorFields'
import PlacementField from '../../fields/PlacementField.vue'
import TransitionField from '../../fields/TransitionField.vue'
import ConditionField from './ConditionField.vue'
import LenField from './LenField.vue'

const props = defineProps<{
  modelValue: Twin2dPrimBase
  slots?: readonly Twin2dSlot[]
}>()

const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([]) // 空数据槽列表默认常量
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dPrimBase]
  blur: []
}>()

const CENTER_ORIGIN = '50% 50%' // 默认中心变换基点
const NO_ANIM = '' // 无循环动画选项值
const ANIM_MS = 1000 // 循环动画默认时长毫秒数
const ANIM_RANGE = { min: 1, max: 60_000, step: 100 } // 循环动画时长输入范围
const SCALE_RANGE = { min: 0.01, step: 0.05 } // 等比缩放输入范围
const Z_RANGE = { step: 1 } // 层级号输入步长
const ROTATE_RANGE = { step: 15 } // 旋转角度输入步长

// 循环动画类型中文标签
const ANIM_LABELS: Readonly<Record<Twin2dAnimKind, string>> = {
  none: '不动',
  pulse: '脉冲',
  blink: '闪烁',
  breathe: '呼吸',
  dash: '流动虚线',
}

// 指针事件策略中文标签
const POINTER_LABELS: Readonly<Record<Twin2dPointerEvents, string>> = {
  auto: '照常吃指针事件',
  none: '不吃指针事件（整枝穿透）',
}

// 循环动画下拉选项
const ANIM_OPTIONS = [
  { value: NO_ANIM, label: ANIM_LABELS.none },
  ...TWIN_2D_ANIM_KINDS.filter((kind) => kind !== 'none').map((value) => ({
    value,
    label: ANIM_LABELS[value],
  })),
]

const POINTER_OPTIONS = enumOptions(TWIN_2D_POINTER_EVENTS, POINTER_LABELS) // 指针事件下拉选项

const origin = ref(CENTER_ORIGIN)
const focused = ref(false)

watch(
  () => props.modelValue.transformOrigin,
  (value) => {
    if (!focused.value) origin.value = value
  },
  { immediate: true },
)

const animValue = computed(() => {
  const anim = props.modelValue.anim
  return anim === null || anim.kind === 'none' ? NO_ANIM : anim.kind
})

/**
 * 更新基础属性中的指定字段。
 * @param patch 需要更新的字段
 */
function write(patch: Partial<Twin2dPrimBase>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新图元宽度或高度。
 * @param key 尺寸字段名
 * @param len 新的长度值
 */
function writeSize(key: 'w' | 'h', len: Twin2dLen | null): void {
  if (len === null) return
  write({ size: { ...props.modelValue.size, [key]: len } })
}

/**
 * 更新循环动画类型。
 * @param next 目标动画类型值
 */
function writeAnim(next: string): void {
  if (next === NO_ANIM) {
    write({ anim: null })
    return
  }
  const kind = TWIN_2D_ANIM_KINDS.find((item) => item === next)
  if (kind === undefined) return
  write({
    anim: { kind, durationMs: props.modelValue.anim?.durationMs ?? 1000 },
  })
}

/**
 * 更新循环动画时长。
 * @param durationMs 动画时长毫秒数
 */
function writeDuration(durationMs: number): void {
  const anim = props.modelValue.anim
  if (anim !== null) write({ anim: { ...anim, durationMs } })
}

/**
 * 更新指针事件响应策略。
 * @param next 指针事件选项值
 */
function writePointer(next: string): void {
  const found = TWIN_2D_POINTER_EVENTS.find((item) => item === next)
  if (found !== undefined) write({ pointerEvents: found })
}

/** 标记变换基点输入框进入聚焦状态。 */
function onOriginFocusIn(): void {
  focused.value = true
}

/** 结束聚焦并将变换基点输入恢复为当前属性值。 */
function onOriginFocusOut(): void {
  focused.value = false
  origin.value = props.modelValue.transformOrigin
}

/**
 * 更新变换基点配置。
 * @param raw 输入的变换基点文本
 */
function writeOrigin(raw: string): void {
  origin.value = raw
  write({ transformOrigin: sanitizeCssValue(raw, CENTER_ORIGIN) })
}

/**
 * 更新图元摆位配置。
 * @param at 新的摆位配置
 */
function writeAt(at: Twin2dPlacement): void {
  write({ at })
}

/**
 * 更新图元渲染条件。
 * @param when 新的渲染条件或空值
 */
function writeWhen(when: Twin2dCondition | null): void {
  write({ when })
}

/**
 * 更新图元属性过渡配置。
 * @param transition 新的过渡配置或空值
 */
function writeTransition(transition: Twin2dTransition | null): void {
  write({ transition })
}
</script>

<template>
  <div class="flex flex-col gap-3" @focusout="emit('blur')">
    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">摆位</h4>
      <PlacementField
        :model-value="modelValue.at"
        data-test="base-at"
        @update:model-value="writeAt"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">尺寸</h4>
      <div class="grid grid-cols-2 gap-1.5">
        <LenField
          :model-value="modelValue.size.w"
          label="宽"
          data-test="base-w"
          @update:model-value="writeSize('w', $event)"
        />
        <LenField
          :model-value="modelValue.size.h"
          label="高"
          data-test="base-h"
          @update:model-value="writeSize('h', $event)"
        />
      </div>
    </section>

    <DtDisclosure
      title="尺寸限制、层级与指针"
      :default-open="false"
      data-test="base-advanced-layout"
    >
      <div class="grid grid-cols-2 gap-1.5">
        <LenField
          :model-value="modelValue.minWidth"
          label="最小宽"
          placeholder="留空 = 不限"
          nullable
          data-test="base-min-w"
          @update:model-value="write({ minWidth: $event })"
        />
        <LenField
          :model-value="modelValue.maxWidth"
          label="最大宽"
          placeholder="留空 = 不限"
          nullable
          data-test="base-max-w"
          @update:model-value="write({ maxWidth: $event })"
        />
        <DtNumberInput
          :model-value="modelValue.z"
          :range="Z_RANGE"
          label="层号"
          hint="非 0 时它压过文档序"
          size="sm"
          :steppers="false"
          data-test="base-z"
          @update:model-value="write({ z: $event ?? 0 })"
        />
        <DtNumberInput
          :model-value="modelValue.opacity"
          :range="TWIN_2D_UNIT_RANGE"
          label="不透明度"
          size="sm"
          :steppers="false"
          data-test="base-opacity"
          @update:model-value="write({ opacity: $event ?? 1 })"
        />
      </div>
      <DtCheckbox
        :model-value="modelValue.hidden"
        label="隐藏当前分支"
        data-test="base-hidden"
        @update:model-value="write({ hidden: $event })"
      />
      <DtSelect
        :model-value="modelValue.pointerEvents"
        :options="POINTER_OPTIONS"
        label="指针事件"
        hint="悬浮卡一类要选穿透，否则 hover 会自我抖动"
        size="sm"
        data-test="base-pointer"
        @update:model-value="writePointer"
      />
    </DtDisclosure>

    <DtDisclosure
      title="变换、条件与动效"
      :default-open="false"
      data-test="base-advanced-fx"
    >
      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">变换</h4>
        <div class="grid grid-cols-2 gap-1.5">
          <DtNumberInput
            :model-value="modelValue.rotate"
            :range="ROTATE_RANGE"
            label="旋转"
            unit="°"
            size="sm"
            :steppers="false"
            data-test="base-rotate"
            @update:model-value="write({ rotate: $event ?? 0 })"
          />
          <DtNumberInput
            :model-value="modelValue.scale"
            :range="SCALE_RANGE"
            label="等比缩放"
            size="sm"
            :steppers="false"
            data-test="base-scale"
            @update:model-value="write({ scale: $event ?? 1 })"
          />
        </div>
        <div @focusin="onOriginFocusIn" @focusout="onOriginFocusOut">
          <DtInput
            :model-value="origin"
            label="变换基点"
            placeholder="50% 50%"
            hint="旋转与缩放使用同一基点。"
            size="sm"
            data-test="base-origin"
            @update:model-value="writeOrigin"
          />
        </div>
        <DtCheckbox
          :model-value="modelValue.keepUpright"
          label="节点旋转时保持正立"
          data-test="base-upright"
          @update:model-value="write({ keepUpright: $event })"
        />
      </section>

      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">渲染条件</h4>
        <ConditionField
          :model-value="modelValue.when"
          :slots="availableSlots"
          data-test="base-when"
          @update:model-value="writeWhen"
        />
      </section>

      <section class="flex flex-col gap-1.5">
        <h4 class="text-xs font-medium text-text-secondary">动效</h4>
        <div class="grid grid-cols-2 gap-1.5">
          <DtSelect
            :model-value="animValue"
            :options="ANIM_OPTIONS"
            label="循环动画"
            size="sm"
            data-test="base-anim"
            @update:model-value="writeAnim"
          />
          <DtNumberInput
            v-if="modelValue.anim !== null"
            :model-value="modelValue.anim.durationMs"
            :range="ANIM_RANGE"
            label="一轮时长"
            unit="ms"
            size="sm"
            :steppers="false"
            data-test="base-anim-ms"
            @update:model-value="writeDuration($event ?? ANIM_MS)"
          />
        </div>
        <TransitionField
          :model-value="modelValue.transition"
          data-test="base-transition"
          @update:model-value="writeTransition"
        />
      </section>
    </DtDisclosure>
  </div>
</template>
