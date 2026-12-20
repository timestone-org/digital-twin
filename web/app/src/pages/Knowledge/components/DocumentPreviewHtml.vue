<script setup lang="ts">
/** @fileoverview 知识库原件的 HTML 静态沙箱预览组件，仅渲染静态版式并禁用脚本与交互。 */
const props = defineProps<{ text: string; name: string }>()
</script>

<template>
  <iframe
    class="doc-html"
    sandbox=""
    referrerpolicy="no-referrer"
    :title="`${props.name} 的预览`"
    :srcdoc="props.text"
  />
</template>

<style scoped lang="scss">
.doc-html {
  min-height: 0;
  flex: 1;
  width: 100%;
  border: none;
  background: var(--fx-const-paper);
}
</style>
