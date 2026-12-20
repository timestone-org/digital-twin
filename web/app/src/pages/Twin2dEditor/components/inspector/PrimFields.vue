<script setup lang="ts">
/**
 * @fileoverview 图元属性分发面板，按图元类型渲染盒、矢量、图标或文本字段编辑器。
 */
import type {
  Twin2dBoxPrim,
  Twin2dIcoPrim,
  Twin2dPrim,
  Twin2dPrimKind,
  Twin2dSlot,
  Twin2dTxtPrim,
  Twin2dVecPrim,
} from '@dt/twin2d'
import { computed } from 'vue'

import type { Twin2dPointSeq } from '../../scripts/shapeText'
import BoxFields from './prim/BoxFields.vue'
import IcoFields from './prim/IcoFields.vue'
import TxtFields from './prim/TxtFields.vue'
import VecFields from './prim/VecFields.vue'

const props = defineProps<{
  modelValue: Twin2dPrim
  /** 画布取点结果，未取点时为空。 */
  picked?: Twin2dPointSeq | null
  /** 是否允许发起画布取点。 */
  canPick?: boolean
  /** 当前样式已声明的数据槽列表。 */
  slots?: readonly Twin2dSlot[]
}>()

// 未传入槽位时的默认空列表
const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([])
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dPrim]
  /** 请求进入取点模式。 */
  pick: [target: 'poly' | 'path']
  /** 请求退出取点模式。 */
  pickEnd: []
  blur: []
}>()

// 图元类型标签映射
const KIND_LABELS: Readonly<Record<Twin2dPrimKind, string>> = {
  box: '盒',
  vec: '矢量',
  ico: '图标',
  txt: '文本',
}

const box = computed<Twin2dBoxPrim | null>(() =>
  props.modelValue.kind === 'box' ? props.modelValue : null,
)
const vec = computed<Twin2dVecPrim | null>(() =>
  props.modelValue.kind === 'vec' ? props.modelValue : null,
)
const ico = computed<Twin2dIcoPrim | null>(() =>
  props.modelValue.kind === 'ico' ? props.modelValue : null,
)
const txt = computed<Twin2dTxtPrim | null>(() =>
  props.modelValue.kind === 'txt' ? props.modelValue : null,
)

const kindLabel = computed(() => KIND_LABELS[props.modelValue.kind])

/**
 * 向外发送更新后的图元。
 * @param next 新的图元数据
 */
function write(next: Twin2dPrim): void {
  emit('update:modelValue', next)
}

/** 通知结束当前连续输入分段。 */
function onBlur(): void {
  emit('blur')
}
</script>

<template>
  <div
    class="flex flex-col gap-2"
    :data-kind="modelValue.kind"
    data-test="prim-fields"
  >
    <p class="truncate text-xs text-text-disabled" data-test="prim-id">
      {{ modelValue.id }} · {{ kindLabel }}
    </p>

    <BoxFields
      v-if="box !== null"
      :model-value="box"
      :slots="availableSlots"
      @update:model-value="write"
      @blur="onBlur"
    />
    <VecFields
      v-else-if="vec !== null"
      :model-value="vec"
      :picked="picked ?? null"
      :can-pick="canPick === true"
      :slots="availableSlots"
      @update:model-value="write"
      @pick="emit('pick', $event)"
      @pick-end="emit('pickEnd')"
      @blur="onBlur"
    />
    <IcoFields
      v-else-if="ico !== null"
      :model-value="ico"
      :slots="availableSlots"
      @update:model-value="write"
      @blur="onBlur"
    />
    <TxtFields
      v-else-if="txt !== null"
      :model-value="txt"
      :slots="availableSlots"
      @update:model-value="write"
      @blur="onBlur"
    />
  </div>
</template>
