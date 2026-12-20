<script setup lang="ts">
/**
 * @fileoverview 变体编辑面板，提供单条变体的顺序调整、命中条件、
 * 节点根覆盖及图元属性覆盖配置能力。
 */
import type {
  Twin2dCondition,
  Twin2dPrim,
  Twin2dPrimPatch,
  Twin2dRootPatch,
  Twin2dSlot,
  Twin2dVariant,
} from '@dt/twin2d'
import { DtButton, DtHelpTip, DtSelect } from '@dt/ui'
import { computed } from 'vue'

import { findTwin2dPrim } from '../../scripts/primOps'
import { twin2dPatchOptions } from '../../scripts/primTreeRows'
import type { Twin2dOrderMove } from '../../scripts/nodeOps'
import ConditionField from './prim/ConditionField.vue'
import RootPatchFields from './prim/RootPatchFields.vue'
import VariantPatchRow from './prim/VariantPatchRow.vue'

const props = defineProps<{
  modelValue: Twin2dVariant
  /** 当前样式的图元树列表。 */
  prims: readonly Twin2dPrim[]
  /** 当前变体在列表中的顺序索引。 */
  order: number
  /** 当前样式下的变体总数。 */
  total: number
  /** 当前样式已声明的数据槽列表。 */
  slots?: readonly Twin2dSlot[]
}>()

// 未传入槽位时的默认空列表
const NO_SLOTS: readonly Twin2dSlot[] = Object.freeze([])
const availableSlots = computed<readonly Twin2dSlot[]>(
  () => props.slots ?? NO_SLOTS,
)

const emit = defineEmits<{
  'update:modelValue': [Twin2dVariant]
  /** 请求调整当前变体顺序。 */
  move: [move: Twin2dOrderMove]
  blur: []
}>()

const patch = computed(() => props.modelValue.patch)

/** 图元覆盖展示行列表。 */
const rows = computed(() =>
  Object.entries(patch.value).map(([primId, one]) => ({
    primId,
    patch: one,
    base: findTwin2dPrim(props.prims, primId)?.prim ?? null,
  })),
)

/** 尚未添加覆盖的图元选项。 */
const addable = computed(() => twin2dPatchOptions(props.prims, patch.value))

const seatText = computed(
  () => `第 ${props.order + 1} 条 / 共 ${props.total} 条`,
)

/**
 * 向外发送更新后的变体数据。
 * @param patched 要更新的变体字段
 */
function write(patched: Partial<Twin2dVariant>): void {
  emit('update:modelValue', { ...props.modelValue, ...patched })
}

/**
 * 更新变体命中条件。
 * @param when 新的命中条件
 */
function writeWhen(when: Twin2dCondition | null): void {
  if (when !== null) write({ when })
}

/**
 * 更新节点根覆盖属性。
 * @param rootPatch 新的根覆盖配置
 */
function writeRoot(rootPatch: Twin2dRootPatch): void {
  write({ rootPatch })
}

/**
 * 更新指定图元的覆盖补丁。
 * @param primId 目标图元标识
 * @param one 新的覆盖补丁内容
 */
function writePatch(primId: string, one: Twin2dPrimPatch): void {
  write({ patch: { ...patch.value, [primId]: one } })
}

/**
 * 为指定图元新增空覆盖条目。
 * @param primId 目标图元标识
 */
function addPatch(primId: string): void {
  if (patch.value[primId] !== undefined) return
  write({ patch: { ...patch.value, [primId]: {} } })
}

/**
 * 移除指定图元的覆盖条目。
 * @param primId 目标图元标识
 */
function removePatch(primId: string): void {
  const kept = Object.entries(patch.value).filter(([key]) => key !== primId)
  write({ patch: Object.fromEntries(kept) })
}

/** 通知结束当前连续输入分段。 */
function onBlur(): void {
  emit('blur')
}
</script>

<template>
  <div class="flex flex-col gap-3" data-test="variant-fields">
    <section class="flex flex-col gap-1.5">
      <div class="flex items-center gap-1">
        <span class="min-w-0 flex-1 truncate text-xs text-text-secondary">
          {{ seatText }}
        </span>
        <DtHelpTip
          label="变体优先级说明"
          text="所有命中的变体都按列表顺序应用。例如两条变体都修改同一图元的填充色，排在后面的颜色生效；只由前一条设置的属性会保留。"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-up"
          :disabled="order === 0"
          aria-label="上移变体"
          title="上移变体"
          data-test="variant-up"
          @click="emit('move', 'backward')"
        />
        <DtButton
          size="xs"
          variant="ghost"
          intent="neutral"
          icon="arrow-down"
          :disabled="order >= total - 1"
          aria-label="下移变体"
          title="下移变体"
          data-test="variant-down"
          @click="emit('move', 'forward')"
        />
      </div>
      <p class="text-xs text-text-disabled" data-test="variant-order-hint">
        同一属性以排在后面的变体为准。
      </p>
    </section>

    <section class="flex flex-col gap-1.5">
      <h3 class="text-xs font-medium text-text-secondary">命中条件</h3>
      <ConditionField
        :model-value="modelValue.when"
        :slots="availableSlots"
        required
        data-test="variant-when"
        @update:model-value="writeWhen"
        @blur="onBlur"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h3 class="text-xs font-medium text-text-secondary">节点根覆盖</h3>
      <RootPatchFields
        :model-value="modelValue.rootPatch"
        data-test="variant-root"
        @update:model-value="writeRoot"
        @blur="onBlur"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h3 class="text-xs font-medium text-text-secondary">图元覆盖</h3>
      <VariantPatchRow
        v-for="row in rows"
        :key="row.primId"
        :prim-id="row.primId"
        :base="row.base"
        :patch="row.patch"
        @update="writePatch(row.primId, $event)"
        @remove="removePatch(row.primId)"
        @blur="onBlur"
      />
      <DtSelect
        v-if="addable.length > 0"
        model-value=""
        :options="addable"
        :display="{ placeholder: '添加图元属性覆盖…' }"
        size="sm"
        aria-label="添加图元属性覆盖"
        data-test="variant-add-patch"
        @update:model-value="addPatch"
      />
    </section>
  </div>
</template>
