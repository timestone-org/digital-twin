<script setup lang="ts">
/** @fileoverview 已部署模型的后端关键词检索与启停状态筛选。 */
import { DtButton, DtIcon, DtInput, DtSelect } from '@dt/ui'
import { ref } from 'vue'

defineProps<{ status: string; disabled: boolean }>()
const emit = defineEmits<{ search: [query: string]; status: [value: string] }>()
const keyword = ref('')
const statuses = [
  { value: 'all', label: '全部状态' },
  { value: 'enabled', label: '已启用' },
  { value: 'disabled', label: '已停用' },
]
</script>

<template>
  <form
    class="flex flex-wrap items-center gap-2"
    @submit.prevent="emit('search', keyword.trim())"
  >
    <DtInput
      v-model="keyword"
      class="w-72 max-w-full"
      type="search"
      aria-label="搜索已发布模型"
      :maxlength="128"
      :disabled="disabled"
      size="sm"
      placeholder="服务、模型或工作流名称与编码"
    >
      <template #leading><DtIcon name="search" :size="14" /></template>
    </DtInput>
    <DtButton
      type="button"
      size="sm"
      variant="outline"
      intent="neutral"
      icon="search"
      aria-label="搜索已发布模型"
      :disabled="disabled"
      @click="emit('search', keyword.trim())"
    >
      查询
    </DtButton>
    <DtSelect
      :model-value="status"
      aria-label="服务状态"
      :options="statuses"
      :display="{ searchable: false }"
      :disabled="disabled"
      size="sm"
      @update:model-value="emit('status', $event)"
    />
  </form>
</template>
