<script setup lang="ts">
/**
 * @fileoverview 卡片型模块的内容骨架组件，包含可选的统一标题栏与主体插槽。
 */
import { computed } from 'vue'

import ModuleTitleBar from './ModuleTitleBar.vue'
import { readTrimmedText } from './config'

const props = defineProps<{ title?: string }>()

const heading = computed(() => readTrimmedText(props.title))
</script>

<template>
  <div class="module-panel">
    <ModuleTitleBar v-if="heading !== ''" :title="heading" />
    <div class="module-panel__body"><slot /></div>
  </div>
</template>

<style scoped lang="scss">
.module-panel {
  display: flex;
  width: 100%;
  height: 100%;
  min-height: 0;
  flex-direction: column;
}

.module-panel__body {
  min-height: 0;
  flex: 1;
}
</style>
