<script setup lang="ts">
/**
 * @fileoverview 矢量图元属性编辑表单，涵盖几何、填充、描边、局部渐变、拉伸选项与基础图元属性。
 */
import type {
  Twin2dPaint,
  Twin2dPrimBase,
  Twin2dShape,
  Twin2dSlot,
  Twin2dVecCoord,
  Twin2dVecPrim,
} from '@dt/twin2d'
import { DtCheckbox, DtDisclosure } from '@dt/ui'
import { computed } from 'vue'

import type { Twin2dPointSeq } from '../../../scripts/shapeText'
import GeometryField from '../../fields/GeometryField.vue'
import StrokePassList from '../../fields/StrokePassList.vue'
import GradientList from './GradientList.vue'
import PaintField from './PaintField.vue'
import PrimBaseFields from './PrimBaseFields.vue'

const props = defineProps<{
  modelValue: Twin2dVecPrim
  picked?: Twin2dPointSeq | null
  canPick?: boolean
  slots?: readonly Twin2dSlot[]
}>()

const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([]) // 空数据槽列表默认常量
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dVecPrim]
  pick: [target: 'poly' | 'path']
  pickEnd: []
  blur: []
}>()

const NO_STROKE = '一遍都没有 = 按 SVG 缺省的 1px 画，与整张图的线宽对不上' // 空描边提示文案
const NO_GRADIENT = '建了渐变，上面那一格才选得到「本图元的渐变」' // 空渐变提示文案

const gradientIds = computed(() =>
  props.modelValue.gradients.map((one) => one.id),
)

const usedGradient = computed(() =>
  props.modelValue.fill.kind === 'gradient' ? props.modelValue.fill.id : '',
)

/**
 * 更新矢量图元的部分属性。
 * @param patch 需要更新的字段
 */
function write(patch: Partial<Twin2dVecPrim>): void {
  emit('update:modelValue', { ...props.modelValue, ...patch })
}

/**
 * 更新矢量图元的基础属性。
 * @param base 新的基础属性
 */
function writeBase(base: Twin2dPrimBase): void {
  emit('update:modelValue', { ...props.modelValue, ...base })
}

/**
 * 更新矢量图元的几何形状。
 * @param shape 新的几何形状
 */
function writeShape(shape: Twin2dShape): void {
  write({ shape })
}

/**
 * 更新矢量图元的坐标口径。
 * @param coord 新的坐标口径
 */
function writeCoord(coord: Twin2dVecCoord): void {
  write({ coord })
}

/**
 * 更新矢量图元的填充配置。
 * @param fill 新的填充配置
 */
function writeFill(fill: Twin2dPaint): void {
  write({ fill })
}
</script>

<template>
  <div class="flex flex-col gap-3" @focusout="emit('blur')">
    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">几何</h4>
      <GeometryField
        :model-value="modelValue.shape"
        :coord="modelValue.coord"
        :picked="picked ?? null"
        :can-pick="canPick === true"
        data-test="vec-shape"
        @update:model-value="writeShape"
        @update:coord="writeCoord"
        @pick="emit('pick', $event)"
        @pick-end="emit('pickEnd')"
      />
      <DtCheckbox
        :model-value="modelValue.stretch"
        label="非等比盒上拉伸填满"
        data-test="vec-stretch"
        @update:model-value="write({ stretch: $event })"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">填充</h4>
      <PaintField
        :model-value="modelValue.fill"
        :gradient-ids="gradientIds"
        data-test="vec-fill"
        @update:model-value="writeFill"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">描边</h4>
      <StrokePassList
        :model-value="modelValue.strokes"
        :hint="NO_STROKE"
        data-test="vec-strokes"
        @update:model-value="write({ strokes: $event })"
      />
    </section>

    <PrimBaseFields
      :model-value="modelValue"
      :slots="availableSlots"
      @update:model-value="writeBase"
    />

    <DtDisclosure
      title="局部渐变"
      :default-open="false"
      data-test="vec-advanced"
    >
      <GradientList
        :model-value="modelValue.gradients"
        :used-id="usedGradient"
        :hint="NO_GRADIENT"
        data-test="vec-gradients"
        @update:model-value="write({ gradients: $event })"
      />
    </DtDisclosure>
  </div>
</template>
