<script setup lang="ts">
/** @fileoverview 向现场设备下发点位写值的确认弹窗，展示目标信息并防止重复提交。 */
import { computed, ref, watch } from 'vue'
import type { CollectPoint, PointSample } from '@dt/contracts'
import {
  DtButton,
  DtField,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTag,
} from '@dt/ui'

import { newIdempotencyKey } from '@/api/idempotency'
import { formatSample } from '../scripts/liveFormat'

const props = defineProps<{
  busy?: boolean
  modelValue: boolean
  point: CollectPoint | null
  /** 该点位此刻的读数，没有就是 undefined。 */
  sample: PointSample | undefined
}>()
const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  write: [payload: { value: unknown; key: string }]
}>()

// 布尔点位写入值选项
const BOOL_OPTIONS = [
  { value: 'true', label: '真（ON）' },
  { value: 'false', label: '假（OFF）' },
]

const draft = ref('')
const error = ref<string | null>(null)
/** 这一次下发意图的幂等键。换点位、重开弹窗或改了要下发的值就换一个。 */
const key = ref(newIdempotencyKey())

watch(
  () => [props.modelValue, props.point] as const,
  ([open]) => {
    if (!open) return
    draft.value = props.point?.data_type === 'bool' ? 'true' : ''
    error.value = null
    key.value = newIdempotencyKey()
  },
  { immediate: true },
)

watch(draft, () => {
  key.value = newIdempotencyKey()
})

const current = computed(() => formatSample(props.sample, props.point?.unit))

/** 按点位数据类型校验并解析输入值为待下发内容。 */
function parseValue(): { value: unknown } | { error: string } {
  const type = props.point?.data_type ?? 'string'
  const raw = draft.value.trim()
  if (type === 'bool') return { value: raw === 'true' }
  if (type === 'string') return { value: draft.value }
  if (raw === '') return { error: '请填写要下发的值' }
  const parsed = Number(raw)
  if (!Number.isFinite(parsed)) return { error: `「${raw}」不是有效的数值` }
  if (type === 'int' && !Number.isInteger(parsed)) {
    return { error: '这是整数点位，请填整数' }
  }
  return { value: parsed }
}

/** 校验输入值并触发写值下发事件。 */
function submit(): void {
  if (props.busy) return
  const result = parseValue()
  if ('error' in result) {
    error.value = result.error
    return
  }
  error.value = null
  emit('write', { value: result.value, key: key.value })
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="下发写值"
    width="30rem"
    @update:model-value="!busy && emit('update:modelValue', $event)"
  >
    <div v-if="point" class="flex flex-col gap-3">
      <DtNotice intent="warning" icon="alert-triangle">
        确认后将直接向现场设备写入数据。请核对目标点位、寻址串和写入值。
      </DtNotice>

      <dl class="m-0 grid grid-cols-[5rem_1fr] gap-x-3 gap-y-1.5 text-sm">
        <dt class="text-text-secondary">点位</dt>
        <dd class="m-0">
          {{ point.name }}
          <DtTag class="ml-1" mono size="sm">{{ point.code }}</DtTag>
        </dd>
        <dt class="text-text-secondary">寻址串</dt>
        <dd class="m-0 break-all font-mono text-xs">{{ point.address }}</dd>
        <dt class="text-text-secondary">当前值</dt>
        <dd class="m-0 font-mono">{{ current.text }}</dd>
      </dl>

      <DtNotice v-if="error" intent="danger" icon="alert-circle">
        {{ error }}
      </DtNotice>

      <DtField :label="`要写入的值（${point.data_type}）`">
        <DtSelect
          v-if="point.data_type === 'bool'"
          v-model="draft"
          :options="BOOL_OPTIONS"
        />
        <DtInput
          v-else
          v-model="draft"
          class="font-mono"
          :placeholder="point.data_type === 'string' ? '任意文本' : '数字'"
        />
      </DtField>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy ?? false"
        @click="emit('update:modelValue', false)"
      >
        取消
      </DtButton>
      <DtButton intent="warning" :loading="busy ?? false" @click="submit"
        >下发</DtButton
      >
    </template>
  </DtModal>
</template>
