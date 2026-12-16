<script setup lang="ts">
/** @fileoverview 素材画廊卡片，提供缩略图、文件信息和常用操作。 */
import { DtButton, DtIcon, DtTag } from '@dt/ui'

import type { Asset } from '@/api/assets'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import { assetFormat } from '../scripts/assetsView'
import AssetPreview from './AssetPreview.vue'
import AssetQuickActions from './AssetQuickActions.vue'

defineProps<{ asset: Asset }>()
const emit = defineEmits<{ open: []; copy: []; download: [] }>()
</script>

<template>
  <article class="dt-asset-card">
    <DtButton
      variant="ghost"
      intent="neutral"
      class="dt-asset-card__preview"
      aria-label="预览"
      :aria-describedby="`asset-name-${asset.id}`"
      :title="`预览 ${asset.name}`"
      @click="emit('open')"
    >
      <AssetPreview :asset="asset" presentation="gallery" />
      <span class="dt-asset-card__eye"><DtIcon name="eye" :size="16" /></span>
    </DtButton>
    <div class="dt-asset-card__info">
      <div class="flex min-w-0 items-center justify-between gap-2">
        <h2
          :id="`asset-name-${asset.id}`"
          class="m-0 truncate text-sm font-semibold"
          :title="asset.name"
        >
          {{ asset.name }}
        </h2>
        <div class="flex shrink-0 items-center gap-1">
          <DtTag
            v-if="asset.kind === 'model' && (asset.effectCount ?? 0) > 0"
            size="sm"
            intent="info"
          >
            含 {{ asset.effectCount }} 套特效
          </DtTag>
          <DtTag mono>{{ assetFormat(asset) }}</DtTag>
        </div>
      </div>
      <p class="m-0 flex items-center gap-2 text-xs text-text-secondary">
        <span class="shrink-0 tabular-nums">{{
          formatSize(asset.sizeBytes)
        }}</span>
        <span aria-hidden="true">·</span>
        <time
          :datetime="asset.createdAt"
          class="truncate"
          :title="formatDateTime(asset.createdAt)"
        >
          {{ formatDateTime(asset.createdAt) }}
        </time>
      </p>
    </div>
    <footer class="dt-asset-card__footer">
      <span
        class="min-w-0 truncate text-xs text-text-secondary"
        :title="asset.createdBy"
      >
        {{ asset.createdBy }}
      </span>
      <div class="flex shrink-0 gap-1">
        <AssetQuickActions @copy="emit('copy')" @download="emit('download')" />
      </div>
    </footer>
  </article>
</template>

<style scoped lang="scss">
.dt-asset-card {
  display: flex;
  flex-direction: column;
  padding: 8px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  background: var(--surface-panel);

  &:focus-within,
  &:hover {
    border-color: var(--border-hover);
  }

  &__preview {
    position: relative;
    width: 100%;
    height: clamp(8.5rem, 11vw, 17rem);
    padding: 0;
    border-radius: var(--radius-md);

    :deep(.dt-btn__label) {
      width: 100%;
      height: 100%;
    }
  }

  &__eye {
    position: absolute;
    right: 10px;
    bottom: 10px;
    display: grid;
    width: 28px;
    height: 28px;
    place-items: center;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-raised);
    color: var(--text-primary);
  }

  &__info {
    display: grid;
    padding: 9px 4px 8px;
    gap: 4px;
  }

  &__footer {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    padding: 4px 0 0 4px;
    border-top: 1px solid var(--border-subtle);
    gap: 8px;
  }
}
</style>
