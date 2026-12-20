<script setup lang="ts">
/**
 * @fileoverview 部件装配层级配置组件，支持指定上级部件、查看子件列表并跳转选中子件。
 */
import type { TwinPart } from '@dt/twin-config'
import { partAssembly, partChildren } from '@dt/twin-config'
import { DtButton, DtField, DtNotice, DtSelect } from '@dt/ui'
import { computed } from 'vue'

const props = defineProps<{
  /** 当前编辑的部件。 */
  modelValue: TwinPart
  /** 全部部件列表，用于生成可选上级与下级清单。 */
  parts: readonly TwinPart[]
}>()

const emit = defineEmits<{
  'update:modelValue': [TwinPart]
  /** 跳到另一个部件。 */
  selectPart: [partId: string]
}>()

/**
 * 获取部件的展示名称，名称为空时使用标识。
 * @param part 目标部件
 */
function labelOf(part: TwinPart): string {
  return part.name === '' ? part.id : part.name
}

/** 自己与自己的后代都不能当上级，否则就成环了。 */
const banned = computed(
  () =>
    new Set(
      partAssembly(props.parts, props.modelValue.id).map(
        (node) => node.part.id,
      ),
    ),
)

const parentOptions = computed(() => [
  { value: '', label: '（顶层）' },
  ...props.parts
    .filter((part) => !banned.value.has(part.id))
    .map((part) => ({ value: part.id, label: labelOf(part) })),
])

const children = computed(() => partChildren(props.parts, props.modelValue.id))

/** 上级部件引用是否指向不存在的部件。 */
const dangling = computed(() => {
  const parentId = props.modelValue.parentId
  if (parentId === '') return false
  return !props.parts.some((part) => part.id === parentId)
})

/** 当前部件是否包含下级部件但未启用近距点击详情。 */
const childrenUnreachable = computed(
  () => children.value.length > 0 && props.modelValue.click.near !== 'detail',
)

const unreachableText = computed(
  () =>
    `当前部件包含 ${children.value.length} 个下级部件，但未启用近距点击详情，运行时无法通过该部件打开装配栏。`,
)
</script>

<template>
  <div class="flex flex-col gap-3">
    <DtField
      label="上级部件"
      size="sm"
      hint="设置上级后，可在上级详情的装配栏中切换至当前部件。"
    >
      <DtSelect
        :model-value="modelValue.parentId"
        :options="parentOptions"
        aria-label="上级部件"
        size="sm"
        @update:model-value="
          emit('update:modelValue', { ...modelValue, parentId: $event })
        "
      />
    </DtField>
    <DtNotice v-if="dangling" intent="danger" icon="alert-circle">
      上级部件 {{ modelValue.parentId }} 不存在，当前部件将作为顶层部件处理。
    </DtNotice>

    <DtField
      v-if="children.length > 0"
      :label="`子件（${children.length}）`"
      size="sm"
    >
      <div class="flex flex-wrap gap-1">
        <DtButton
          v-for="child in children"
          :key="child.id"
          variant="soft"
          size="xs"
          :data-test="`part-child-${child.id}`"
          @click="emit('selectPart', child.id)"
        >
          {{ labelOf(child) }}
        </DtButton>
      </div>
    </DtField>
    <DtNotice v-if="childrenUnreachable" intent="warning" icon="alert-triangle">
      {{ unreachableText }}
    </DtNotice>
    <p v-if="children.length === 0" class="text-xs text-text-disabled">
      暂无下级部件。请在目标部件的「上级部件」中选择当前部件。
    </p>
  </div>
</template>
