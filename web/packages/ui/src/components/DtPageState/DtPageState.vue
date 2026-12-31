<script setup lang="ts">
/**
 * @fileoverview 数据加载三态（加载中、出错可重试、空数据）统一展示组件。
 */
import DtButton from '../DtButton/DtButton.vue'
import DtEmpty from '../DtEmpty/DtEmpty.vue'
import DtSpinner from '../DtSpinner/DtSpinner.vue'

withDefaults(
  defineProps<{
    loading?: boolean | undefined
    error?: string | null | undefined
    empty: boolean
    emptyTitle?: string | undefined
    emptyHint?: string | undefined
    emptyIcon?: string | undefined
  }>(),
  {
    loading: false,
    error: null,
    emptyTitle: '暂无数据',
    emptyIcon: 'alert-circle',
  },
)

const emit = defineEmits<{ retry: [] }>()
</script>

<template>
  <div v-if="loading" class="dt-page-state__center">
    <DtSpinner :size="24" />
  </div>
  <DtEmpty v-else-if="error" icon="alert-circle" title="加载失败" :hint="error">
    <DtButton variant="outline" size="sm" @click="emit('retry')">
      重试
    </DtButton>
  </DtEmpty>
  <DtEmpty
    v-else-if="empty"
    :icon="emptyIcon"
    :title="emptyTitle"
    :hint="emptyHint"
  />
  <slot v-else />
</template>

<style scoped lang="scss">
.dt-page-state__center {
  display: flex;
  justify-content: center;
  padding: 40px 0;
}
</style>
