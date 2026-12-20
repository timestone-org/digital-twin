<script setup lang="ts">
/**
 * @fileoverview 模块统一标题栏组件，提供强调竖条、标题文字、装饰分割带与右侧扩展插槽。
 */
import { computed } from 'vue'

import { readTrimmedText } from './config'

const props = defineProps<{ title?: string }>()

const heading = computed(() => readTrimmedText(props.title))
</script>

<template>
  <div class="module-title-bar">
    <span v-if="heading !== ''" class="panel-bar" />
    <span v-if="heading !== ''" class="module-title-bar__text">{{
      heading
    }}</span>
    <span class="module-title-bar__rule" aria-hidden="true" />
    <span v-if="$slots.extra" class="module-title-bar__extra">
      <slot name="extra" />
    </span>
  </div>
</template>

<style scoped lang="scss">
@use '@dt/ui/mixins/dashboard-dialog' as dashboard;
@include dashboard.section-title;
</style>
