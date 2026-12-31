<script setup lang="ts">
/** @fileoverview 空调新建与编辑弹窗，负责维护空调基础信息与所属空间归属。 */
import { computed, ref, watch } from 'vue'
import type { AcUnit } from '@dt/contracts'
import { DtButton, DtInput, DtModal, DtNotice, DtSelect } from '@dt/ui'

import { useFormDirty } from '@/composables/useFormDirty'

import * as hvac from '@/api/hvac'
import { describeError } from '@/composables/useAsyncList'
import {
  PARTIAL_WORKSHOPS_HINT,
  useLocationPicker,
} from '@/features/hvac/useLocationPicker'

const props = defineProps<{
  modelValue: boolean
  unit: AcUnit | null
  initialWorkshop?: string
  initialRoom?: string
}>()

const emit = defineEmits<{
  'update:modelValue': [value: boolean]
  saved: [message: string]
}>()

const {
  workshopId,
  roomId,
  rooms,
  workshopOptions,
  roomOptions,
  loadWorkshops,
  isWorkshopListPartial,
  select,
} = useLocationPicker()
const serial = ref('')
const name = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

const { isDirty } = useFormDirty(
  [serial, name, workshopId, roomId],
  () => props.modelValue,
)

const isEdit = computed(() => props.unit !== null)
const canSubmit = computed(
  () =>
    serial.value.trim() !== '' &&
    name.value.trim() !== '' &&
    roomId.value !== '',
)

watch(
  () => props.modelValue,
  (open) => {
    if (!open) return
    error.value = null
    serial.value = props.unit?.serial ?? ''
    name.value = props.unit?.name ?? ''
    void loadWorkshops()
    selectLocation()
  },
  { immediate: true },
)

/** 根据当前空调或初始参数设置所属车间与房间。 */
function selectLocation() {
  select(
    props.unit?.workshop.id ?? props.initialWorkshop ?? '',
    props.unit?.room.id ?? props.initialRoom ?? '',
  )
}
/** 提交空调表单并在成功后关闭弹窗。 */
async function onSubmit(): Promise<void> {
  if (busy.value || !canSubmit.value) return
  busy.value = true
  error.value = null
  try {
    await save()
    emit('update:modelValue', false)
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    busy.value = false
  }
}

/** 创建或更新空调档案并通知父级保存结果。 */
async function save(): Promise<void> {
  const payload = {
    serial: serial.value.trim(),
    name: name.value.trim(),
    room_id: roomId.value,
  }
  if (props.unit === null) {
    await hvac.createAcUnit(payload)
    emit('saved', '空调已建档')
    return
  }
  await hvac.updateAcUnit(props.unit.id, payload)
  emit('saved', '空调已更新')
}
</script>

<template>
  <DtModal
    width="44rem"
    :model-value="props.modelValue"
    :dirty="isDirty"
    :close-on-backdrop="!busy"
    :title="isEdit ? '编辑空调' : '新建空调'"
    description="序号是全场唯一的设备编号。选择车间后即可选择所在房间。"
    @update:model-value="
      (open) => {
        if (!busy) emit('update:modelValue', open)
      }
    "
  >
    <form class="dt-form-grid" @submit.prevent="onSubmit">
      <DtInput
        v-model="serial"
        label="空调序号"
        required
        placeholder="填写铭牌号或资产号"
      />
      <DtInput v-model="name" label="空调名称" required />
      <DtSelect
        v-model="workshopId"
        label="所属车间"
        required
        :options="workshopOptions"
      />
      <DtSelect
        v-model="roomId"
        label="所在房间"
        required
        :disabled="workshopId === ''"
        :options="roomOptions"
      />
      <DtNotice
        v-if="workshopId !== '' && rooms.length === 0"
        class="col-span-full"
        intent="warning"
      >
        当前车间暂无房间，请先在「空间配置」中创建房间。
      </DtNotice>
      <DtNotice
        v-if="isWorkshopListPartial"
        class="col-span-full"
        intent="warning"
      >
        {{ PARTIAL_WORKSHOPS_HINT }}
      </DtNotice>
      <DtNotice v-if="error" class="col-span-full" intent="danger">{{
        error
      }}</DtNotice>
    </form>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="busy"
        @click="
          () => {
            if (!busy) emit('update:modelValue', false)
          }
        "
      >
        取消
      </DtButton>
      <DtButton :loading="busy" :disabled="!canSubmit" @click="onSubmit">
        保存
      </DtButton>
    </template>
  </DtModal>
</template>
