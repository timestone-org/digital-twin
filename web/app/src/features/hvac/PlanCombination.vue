<script setup lang="ts">
/** @fileoverview 按房间机组选择一个计划开机组合。 */
import { onBeforeUnmount, ref } from 'vue'
import { DtButton, DtCheckbox, DtNotice } from '@dt/ui'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { listRoomUnits } from './locationCatalog'

const props = defineProps<{ roomId: string }>()
const emit = defineEmits<{ add: [serials: string[]] }>()
const request = useRacedFetch()
const open = ref(false)
const loading = ref(false)
const error = ref('')
const choices = ref<{ serial: string; name: string }[]>([])
const picked = ref<string[]>([])

async function expand(): Promise<void> {
  open.value = true
  loading.value = true
  error.value = ''
  await request.run((signal) => listRoomUnits(props.roomId, signal), {
    ok: (units) => {
      choices.value = units
    },
    fail: (caught) => {
      error.value = describeError(caught)
    },
    settled: () => {
      loading.value = false
    },
  })
}

function add(): void {
  if (!picked.value.length) return
  emit('add', [...picked.value].sort())
  picked.value = []
  open.value = false
}

function toggle(serial: string, on: boolean): void {
  picked.value = on
    ? [...picked.value, serial]
    : picked.value.filter((item) => item !== serial)
}

onBeforeUnmount(request.cancel)
</script>

<template>
  <DtButton v-if="!open" size="sm" variant="outline" @click="expand">
    自选机组组合
  </DtButton>
  <fieldset
    v-else
    class="flex flex-col gap-2 rounded-md border border-border-subtle p-3"
  >
    <legend class="px-1 text-sm">选择同时启动的机组</legend>
    <DtNotice v-if="error" intent="danger">
      {{ error }} <DtButton size="sm" @click="expand">重试</DtButton>
    </DtNotice>
    <span v-else-if="loading" class="text-sm" role="status">
      正在读取房间机组…
    </span>
    <span v-else-if="!choices.length" class="text-sm">这个房间尚无机组。</span>
    <div v-else class="flex flex-wrap gap-3">
      <DtCheckbox
        v-for="unit in choices"
        :key="unit.serial"
        :model-value="picked.includes(unit.serial)"
        :label="
          unit.name === unit.serial
            ? unit.serial
            : unit.serial + ' · ' + unit.name
        "
        @update:model-value="toggle(unit.serial, $event)"
      />
    </div>
    <div class="flex gap-2">
      <DtButton size="sm" :disabled="!picked.length" @click="add">
        加入组合
      </DtButton>
      <DtButton size="sm" variant="ghost" @click="open = false">收起</DtButton>
    </div>
  </fieldset>
</template>
