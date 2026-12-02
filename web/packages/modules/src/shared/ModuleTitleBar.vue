<script setup lang="ts">
/**
 * @fileoverview 全模块统一的标题头：强调竖条 + 标题文字 + 斜纹装饰带 + 右侧插槽。
 * 排版与动效全部走可注入的 `--card-title-*` 变量，每个 `var()` 的兜底值就是平台默认观感——
 * 「没配这一项」与「配成默认值」因此走同一条渲染路径，不会各长一个样。
 */
import { computed } from 'vue'

import { readTrimmedText } from './config'

const props = defineProps<{ title?: string }>()

// ⚠ 判「有没有标题」要看 trim 之后：一串空格会画出一条有竖条、没有字的空标题栏
const heading = computed(() => readTrimmedText(props.title))
</script>

<template>
  <div class="module-title-bar">
    <span v-if="heading !== ''" class="panel-bar" />
    <span v-if="heading !== ''" class="module-title-bar__text">{{
      heading
    }}</span>
    <!-- 45° 斜纹装饰带。缺省 display:none 不占位，且必须排在 #extra 之前，
         否则会把右侧插槽里的控件挤出行尾。纯装饰，读屏跳过。 -->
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
