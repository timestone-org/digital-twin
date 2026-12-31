<script setup lang="ts">
/** @fileoverview 模型版本与绑定列表的后端检索提交入口。 */
import { DtButton, DtIcon, DtInput } from '@dt/ui'
import { ref } from 'vue'

defineProps<{ label: string; disabled: boolean }>()
const emit = defineEmits<{ search: [query: string] }>()
const keyword = ref('')
</script>

<template>
  <form
    class="flex items-center gap-1.5"
    @submit.prevent="emit('search', keyword.trim())"
  >
    <DtInput
      v-model="keyword"
      type="search"
      :aria-label="label"
      :maxlength="128"
      :disabled="disabled"
      size="sm"
      placeholder="输入关键词后搜索"
    >
      <template #leading><DtIcon name="search" :size="14" /></template>
    </DtInput>
    <DtButton
      type="button"
      size="sm"
      variant="outline"
      intent="neutral"
      icon="search"
      :aria-label="label"
      :disabled="disabled"
      @click="emit('search', keyword.trim())"
    >
      查询
    </DtButton>
  </form>
</template>
