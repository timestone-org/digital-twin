<script setup lang="ts">
/** @fileoverview 素材缩略图，三维模型的 WebGL 预览按需在详情中打开。 */
import { assetUrl } from '@dt/contracts'
import { DtIcon } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { Asset } from '@/api/assets'
import { ASSET_BASE_URL } from '@/config/app'

const props = defineProps<{ asset: Asset; presentation?: 'gallery' }>()

const failed = ref(false)
const isModel = computed(() => props.asset.kind === 'model')

const src = computed(() =>
  isModel.value || failed.value
    ? ''
    : assetUrl(ASSET_BASE_URL, props.asset.kind, props.asset.ref),
)

// 同一个组件会被复用到另一行上，不重置的话上一行的失败会跟着传染
watch(
  () => props.asset.id,
  () => (failed.value = false),
)
</script>

<template>
  <span
    class="dt-asset-preview"
    :class="{ 'is-gallery': presentation === 'gallery', 'is-model': isModel }"
  >
    <!-- alt 留空是刻意的：名字就在同一行，读屏再念一遍文件名只是噪音 -->
    <img
      v-if="src !== ''"
      :src="src"
      alt=""
      loading="lazy"
      decoding="async"
      @error="failed = true"
    />
    <span v-else class="dt-asset-preview__placeholder">
      <DtIcon
        :name="failed ? 'alert-circle' : isModel ? 'layers' : 'image'"
        :size="presentation === 'gallery' ? 32 : 16"
      />
      <span v-if="presentation === 'gallery'">
        {{ failed ? '缩略图不可用' : isModel ? '打开三维预览' : '暂无缩略图' }}
      </span>
    </span>
  </span>
</template>

<style scoped lang="scss">
.dt-asset-preview {
  display: inline-flex;
  width: 2.5rem;
  height: 2.5rem;
  align-items: center;
  justify-content: center;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-secondary);
  overflow: hidden;

  img {
    width: 100%;
    height: 100%;
    object-fit: contain;
  }

  &.is-gallery {
    width: 100%;
    height: 100%;
    border: 0;
    border-radius: var(--radius-md);
    background-image: linear-gradient(
      135deg,
      rgba(var(--accent-primary-rgb), 0.07),
      transparent 70%
    );

    img {
      padding: 6px;
    }
  }

  &.is-gallery.is-model {
    background-image:
      linear-gradient(var(--border-subtle) 1px, transparent 1px),
      linear-gradient(90deg, var(--border-subtle) 1px, transparent 1px);
    background-position: center;
    background-size: 22px 22px;
  }

  &__placeholder {
    display: grid;
    justify-items: center;
    gap: 6px;
    font-size: var(--font-size-caption);
    line-height: var(--line-height-body);
  }
}
</style>
