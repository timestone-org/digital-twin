<script setup lang="ts">
/** @fileoverview 游标分页组件，展示当前页序、本页条数与前后翻页操作。 */
import DtPagination from '../DtPagination/DtPagination.vue'

withDefaults(
  defineProps<{
    /** 从 1 开始的当前页序。 */
    page: number
    /** 当前页记录条数。 */
    count: number
    hasPrev: boolean
    hasNext: boolean
    /** 是否处于加载中状态。 */
    loading?: boolean | undefined
    ariaLabel?: string | undefined
  }>(),
  { loading: false, ariaLabel: '翻页' },
)

const emit = defineEmits<{ prev: []; next: [] }>()
</script>

<template>
  <DtPagination
    :aria-label="ariaLabel"
    :page="page"
    :cursor="{ count, hasPrev, hasNext }"
    :disabled="loading"
    @update:page="$event < page ? emit('prev') : emit('next')"
  />
</template>
