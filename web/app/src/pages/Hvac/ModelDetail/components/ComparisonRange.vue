<script setup lang="ts">
/** @fileoverview 同一份读数下，临时比较所选机组的所有开机组合。 */
import { ref } from 'vue'
import { DtButton, DtCheckbox } from '@dt/ui'

const props = defineProps<{
  serials: string[]
  active: string[]
  busy: boolean
}>()
const emit = defineEmits<{ compare: [units: string[]] }>()
const picked = ref<string[]>([])

function toggle(serial: string, on: boolean): void {
  picked.value = on
    ? [...picked.value, serial]
    : picked.value.filter((item) => item !== serial)
}
</script>

<template>
  <div class="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
    <template v-if="props.serials.length > 6">
      <span>选 1–6 台比较其组合</span>
      <DtCheckbox
        v-for="serial in serials"
        :key="serial"
        :label="serial"
        :model-value="picked.includes(serial)"
        :disabled="busy || (!picked.includes(serial) && picked.length >= 6)"
        @update:model-value="toggle(serial, $event)"
      />
      <DtButton
        size="sm"
        variant="outline"
        :disabled="busy || !picked.length"
        @click="emit('compare', [...picked])"
        >比较所选组合</DtButton
      >
    </template>
    <DtButton
      v-else-if="!active.length"
      size="sm"
      variant="outline"
      :disabled="busy"
      @click="emit('compare', serials)"
    >
      比较全部 {{ 2 ** serials.length - 1 }} 种开机组合
    </DtButton>
    <DtButton
      v-if="active.length"
      size="sm"
      variant="outline"
      :disabled="busy"
      @click="emit('compare', [])"
      >仅看服务组合</DtButton
    >
  </div>
</template>
