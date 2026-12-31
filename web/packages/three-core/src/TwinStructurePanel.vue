<script setup lang="ts">
/** @fileoverview 场景结构树浮层外壳组件，承载会话级显隐提示与层级树。 */
import TwinStructureTree from './TwinStructureTree.vue'
import type { StructureTree } from './useStructureTree'

defineProps<{ tree: StructureTree }>()
</script>

<template>
  <div class="twin-structure" data-test="twin-structure-panel">
    <p class="twin-structure__note text-2xs">
      勾选显隐只影响当前会话，不写回配置
    </p>
    <TwinStructureTree :tree="tree" :nodes="tree.nodes.value" />
  </div>
</template>

<style scoped lang="scss">
.twin-structure {
  position: absolute;
  bottom: var(--twin-bottom-inset, 12px);
  left: 12px;
  width: 15rem;
  max-height: 40%;
  overflow-y: auto;
  background: var(--surface-sunken);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);

  .twin-scene:has(.twin-viewpoints) & {
    max-width: calc(56% - 16px);
  }
  &__note {
    margin: 0;
    padding: 4px 6px;
    color: var(--text-disabled);
  }
}
</style>
