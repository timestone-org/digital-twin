<script setup lang="ts">
/** @fileoverview 知识库原件的图片预览组件。 */
import { onUnmounted, ref, watch } from 'vue'

const props = defineProps<{ blob: Blob; name: string }>()

const src = ref('')

/** 释放当前图片预览地址并清空状态。 */
function release(): void {
  if (src.value !== '') URL.revokeObjectURL(src.value)
  src.value = ''
}

watch(
  () => props.blob,
  (blob) => {
    release()
    src.value = URL.createObjectURL(blob)
  },
  { immediate: true },
)

onUnmounted(release)
</script>

<template>
  <div class="doc-image">
    <img v-if="src !== ''" :src="src" :alt="props.name" />
  </div>
</template>

<style scoped lang="scss">
.doc-image {
  display: flex;
  min-height: 0;
  flex: 1;
  align-items: center;
  justify-content: center;
  padding: 12px;
  background-color: var(--surface-sunken);
  background-image:
    linear-gradient(
      45deg,
      var(--border-subtle) 25%,
      transparent 25% 75%,
      var(--border-subtle) 75%
    ),
    linear-gradient(
      45deg,
      var(--border-subtle) 25%,
      transparent 25% 75%,
      var(--border-subtle) 75%
    );
  background-position:
    0 0,
    8px 8px;
  background-size: 16px 16px;

  img {
    max-width: 100%;
    max-height: 100%;
    object-fit: contain;
  }
}
</style>
