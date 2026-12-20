<script setup lang="ts">
/** @fileoverview 通用删除确认弹窗，存在引用冲突时升级为强制删除确认。 */
import type { FieldError } from '@dt/contracts'
import { computed } from 'vue'
import { DtButton, DtIcon, DtModal } from '@dt/ui'

const props = withDefaults(
  defineProps<{
    modelValue: boolean
    title?: string | undefined
    /** 待删除对象名（高亮显示）。 */
    name?: string | undefined
    /** 普通确认文案（不含名称部分）。 */
    message?: string | undefined
    /** 409 引用冲突文案，非空时进入强制删除确认。 */
    conflict?: string | null | undefined
    details?: readonly FieldError[]
    loading?: boolean | undefined
  }>(),
  {
    title: '删除确认',
    message: '此操作不可撤销。',
    conflict: null,
    details: () => [],
    loading: false,
  },
)

const isBusy = computed(() => props.loading === true)

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  confirm: [force: boolean]
}>()

const hasConflict = computed(
  () => props.conflict !== null && props.conflict !== undefined,
)

const modalTitle = computed(() =>
  hasConflict.value ? '对象正被引用' : (props.title ?? '删除确认'),
)
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="modalTitle"
    width="28rem"
    :close-on-backdrop="!isBusy"
    @update:model-value="emit('update:modelValue', $event)"
  >
    <div class="flex flex-col gap-3">
      <p
        v-if="!hasConflict"
        class="m-0 text-sm leading-relaxed text-text-secondary"
      >
        确定删除<template v-if="name"
          >「<span class="text-accent-secondary">{{ name }}</span
          >」</template
        >？
        {{ message }}
      </p>
      <p
        v-else
        class="m-0 flex items-start gap-2 rounded-md border border-state-warning/40 bg-state-warning/10 px-3 py-2.5 text-xs leading-relaxed text-state-warning"
      >
        <DtIcon name="alert-triangle" :size="14" class="mt-px shrink-0" />
        <span>{{ conflict }}</span>
      </p>
      <ul
        v-if="hasConflict && props.details.length > 0"
        aria-label="引用详情"
        class="m-0 max-h-40 list-none overflow-auto p-0 text-xs text-text-secondary"
      >
        <li v-for="detail in props.details" :key="detail.field" class="py-1">
          {{ detail.message }}
        </li>
      </ul>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="isBusy"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton
        intent="danger"
        :icon="hasConflict ? 'alert-triangle' : 'trash'"
        :loading="isBusy"
        data-test="force-delete-confirm"
        @click="emit('confirm', hasConflict)"
      >
        {{ hasConflict ? '强制删除' : '删除' }}
      </DtButton>
    </template>
  </DtModal>
</template>
