<script setup lang="ts">
/** @fileoverview 工作流列表的名称与编码搜索。 */
import { DtButton, DtIcon, DtInput } from '@dt/ui'

defineProps<{ hasKeyword: boolean }>()
const emit = defineEmits<{ search: []; clear: [] }>()
const keyword = defineModel<string>({ required: true })
</script>

<template>
  <form
    class="dt-ml-list__search"
    role="search"
    @submit.prevent="emit('search')"
  >
    <DtInput
      v-model="keyword"
      aria-label="搜索工作流"
      type="search"
      size="sm"
      placeholder="按名称或编码搜索"
      :maxlength="128"
    >
      <template #leading><DtIcon name="search" :size="14" /></template>
    </DtInput>
    <DtButton
      type="submit"
      size="sm"
      variant="outline"
      intent="neutral"
      icon="search"
    >
      查询
    </DtButton>
    <DtButton
      v-if="hasKeyword"
      size="sm"
      variant="ghost"
      intent="neutral"
      @click="emit('clear')"
    >
      清除
    </DtButton>
  </form>
</template>

<style scoped lang="scss">
.dt-ml-list {
  &__search {
    display: flex;
    flex: 1 1 18rem;
    align-items: center;
    gap: 0.375rem;
    max-inline-size: 27rem;
    min-inline-size: 0;
  }

  &__search :deep(.dt-field) {
    flex: 1;
    min-inline-size: 0;
  }
}
</style>
