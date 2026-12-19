<script setup lang="ts">
/** @fileoverview 素材缩略图，按图标/图片/模型分别呈现比例与占位。 */
import { assetUrl } from '@dt/contracts'
import { DtIcon } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { Asset } from '@/api/assets'
import { ASSET_BASE_URL } from '@/config/app'

const props = defineProps<{ asset: Asset; presentation?: 'gallery' }>()

const failed = ref(false)
const isModel = computed(() => props.asset.kind === 'model')
const isIcon = computed(() => props.asset.kind === 'icon')
const isImage = computed(() => props.asset.kind === 'image')
const isSvg = computed(() => props.asset.contentType === 'image/svg+xml')

const src = computed(() =>
  isModel.value || failed.value
    ? ''
    : assetUrl(ASSET_BASE_URL, props.asset.kind, props.asset.ref),
)

const placeholderIconSize = computed(() => {
  if (props.presentation !== 'gallery') return 16
  if (isIcon.value) return 20
  return isModel.value ? 24 : 26
})

// 同一个组件会被复用到另一行上，不重置的话上一行的失败会跟着传染
watch(
  () => props.asset.id,
  () => (failed.value = false),
)
</script>

<template>
  <span
    class="dt-asset-preview"
    :class="{
      'is-gallery': presentation === 'gallery',
      'is-model': isModel,
      'is-icon': isIcon,
      'is-image': isImage,
    }"
  >
    <!-- alt 留空是刻意的：名字就在同一行，读屏再念一遍文件名只是噪音 -->
    <img
      v-if="src !== ''"
      :src="src"
      :class="{ 'is-svg': isSvg }"
      alt=""
      loading="lazy"
      decoding="async"
      @error="failed = true"
    />
    <span v-else class="dt-asset-preview__placeholder">
      <DtIcon
        :name="failed ? 'alert-circle' : isModel ? 'layers' : 'image'"
        :size="placeholderIconSize"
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
    object-fit: scale-down;
    transition: transform var(--motion-fast) ease;

    &.is-svg {
      object-fit: contain;
    }
  }

  &.is-icon:not(.is-gallery) img {
    padding: 4px;
  }

  &.is-gallery {
    width: 100%;
    height: 100%;
    border: 0;
    border-radius: var(--radius-sm);
    background-color: var(--surface-sunken);
  }

  &.is-gallery.is-image {
    background-image: linear-gradient(
      135deg,
      rgba(var(--accent-primary-rgb), 0.06),
      transparent 72%
    );

    img {
      padding: 4px;
    }
  }

  &.is-gallery.is-icon {
    background-image: radial-gradient(
      circle at 1px 1px,
      var(--border-subtle) 1px,
      transparent 0
    );
    background-position: center;
    background-size: 10px 10px;

    // ⚠ 图标按真实小尺寸收敛：位图用 scale-down 防放大模糊，矢量统一落在 44px 视觉框内
    img {
      max-width: 4.5rem;
      max-height: 3rem;
      padding: 0;
      object-fit: scale-down;

      &.is-svg {
        max-width: 4.25rem;
        max-height: 2.75rem;
        object-fit: contain;
      }
    }
  }

  &.is-gallery.is-model {
    background-image:
      linear-gradient(var(--border-subtle) 1px, transparent 1px),
      linear-gradient(90deg, var(--border-subtle) 1px, transparent 1px);
    background-position: center;
    background-size: 18px 18px;
  }

  &__placeholder {
    display: grid;
    justify-items: center;
    gap: 4px;
    font-size: var(--font-size-caption);
    line-height: var(--line-height-body);
  }
}
</style>
