<script setup lang="ts">
/** @fileoverview 按房间选择开机训练工作流。 */
import { onBeforeUnmount, ref, watch } from 'vue'
import { DtButton, DtNotice, DtSelect } from '@dt/ui'
import { listModelingPipelines } from '@/api/modeling'
import { describeError } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = defineProps<{ roomId: string }>()
const selected = defineModel<string>({ required: true })
const options = ref<{ value: string; label: string }[]>([])
const error = ref('')
const loader = useRacedFetch()
const builtin = { value: 'builtin', label: '内置开机预测' }

async function load(): Promise<void> {
  const room = props.roomId
  error.value = ''
  options.value = []
  await loader.run(
    async (signal) => {
      const choices = [builtin]
      for (let page = 1; ; page++) {
        const result = await listModelingPipelines(
          { page, size: 100, hvacStartupRoomId: room },
          signal,
        )
        choices.push(
          ...result.items.map(({ id, name }) => ({ value: id, label: name })),
        )
        if (page * result.size >= result.total || result.items.length === 0)
          return choices
      }
    },
    {
      ok: (value) => {
        options.value = value
      },
      fail: (cause) => {
        error.value = describeError(cause)
      },
      settled: () => undefined,
    },
  )
}
watch(
  () => props.roomId,
  () => void load(),
  { immediate: true },
)
onBeforeUnmount(loader.cancel)
</script>
<template>
  <div>
    <DtSelect
      v-model="selected"
      label="训练工作流"
      :options="options"
      :disabled="options.length === 0"
    />
    <DtNotice v-if="error" intent="warning"
      >{{ error }} <DtButton size="sm" @click="load">重试</DtButton></DtNotice
    >
  </div>
</template>
