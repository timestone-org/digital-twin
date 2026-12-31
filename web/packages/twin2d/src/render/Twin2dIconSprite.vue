<script setup lang="ts">
/**
 * @fileoverview 内置图标精灵挂载组件，将内置 SVG 符号定义注入当前 DOM 文档。
 */
import iconSprite from './icons.svg?raw'
</script>

<template>
  <!-- eslint-disable-next-line vue/no-v-html -->
  <div class="twin2d-icon-sprite" aria-hidden="true" v-html="iconSprite" />
</template>

<style scoped lang="scss">
.twin2d-icon-sprite {
  position: absolute;
  width: 0;
  height: 0;
  overflow: hidden;
}
</style>
