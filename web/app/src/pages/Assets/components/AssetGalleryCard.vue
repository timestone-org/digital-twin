<script setup lang="ts">
/** @fileoverview 素材画廊卡片，按图标/图片/模型提供紧凑分级排布与常用操作。 */
import { DtButton, DtIcon, DtTag } from '@dt/ui'
import { computed } from 'vue'

import type { Asset } from '@/api/assets'
import { formatDateTime } from '@/utils/datetime'
import { formatSize } from '@/utils/filesize'
import { assetFormat } from '../scripts/assetsView'
import AssetPreview from './AssetPreview.vue'
import AssetQuickActions from './AssetQuickActions.vue'

const props = defineProps<{ asset: Asset }>()
const emit = defineEmits<{ open: []; copy: []; download: [] }>()

const isIcon = computed(() => props.asset.kind === 'icon')
const hasEffects = computed(
  () => props.asset.kind === 'model' && (props.asset.effectCount ?? 0) > 0,
)
const sizeLabel = computed(() => formatSize(props.asset.sizeBytes))
const createdLabel = computed(() => formatDateTime(props.asset.createdAt))
const iconMetaTitle = computed(
  () => `${sizeLabel.value} · ${createdLabel.value} · ${props.asset.createdBy}`,
)
</script>

<template>
  <article class="dt-asset-card" :class="`is-${asset.kind}`">
    <div class="dt-asset-card__media">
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
        <span class="dt-asset-card__eye" aria-hidden="true">
          <DtIcon name="eye" :size="14" />
        </span>
      </DtButton>
      <div class="dt-asset-card__badges">
        <DtTag mono size="sm" class="dt-asset-card__badge">
          {{ assetFormat(asset) }}
        </DtTag>
        <DtTag
          v-if="hasEffects"
          size="sm"
          intent="info"
          class="dt-asset-card__badge dt-asset-card__badge--info"
        >
          含 {{ asset.effectCount }} 套特效
        </DtTag>
      </div>
    </div>

    <div class="dt-asset-card__info">
      <h2
        :id="`asset-name-${asset.id}`"
        class="dt-asset-card__name"
        :title="asset.name"
      >
        {{ asset.name }}
      </h2>
      <p v-if="!isIcon" class="dt-asset-card__meta">
        <span class="shrink-0 tabular-nums">{{ sizeLabel }}</span>
        <span aria-hidden="true">·</span>
        <time
          :datetime="asset.createdAt"
          class="truncate"
          :title="createdLabel"
        >
          {{ createdLabel }}
        </time>
      </p>
    </div>

    <footer class="dt-asset-card__footer">
      <span
        v-if="isIcon"
        class="min-w-0 truncate tabular-nums text-xs text-text-secondary"
        :title="iconMetaTitle"
      >
        {{ sizeLabel }}
      </span>
      <span
        v-else
        class="min-w-0 truncate text-xs text-text-secondary"
        :title="asset.createdBy"
      >
        {{ asset.createdBy }}
      </span>
      <div class="flex shrink-0 gap-0.5">
        <AssetQuickActions @copy="emit('copy')" @download="emit('download')" />
      </div>
    </footer>
  </article>
</template>

<style scoped lang="scss">
.dt-asset-card {
  display: flex;
  flex-direction: column;
  padding: 6px;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-panel);
  transition:
    border-color var(--motion-fast) ease,
    background-color var(--motion-fast) ease;

  &.is-model {
    padding: 8px;
  }

  &:focus-within,
  &:hover {
    border-color: var(--border-hover);

    .dt-asset-card__eye {
      opacity: 1;
    }

    :deep(.dt-asset-preview img) {
      transform: scale(1.04);
    }
  }

  &__media {
    position: relative;
  }

  &__preview {
    position: relative;
    width: 100%;
    height: 6.75rem;
    padding: 0;
    border-radius: var(--radius-sm);

    :deep(.dt-btn__label) {
      width: 100%;
      height: 100%;
    }
  }

  &.is-icon &__preview {
    height: 4.5rem;
  }

  &.is-model &__preview {
    height: 7.75rem;
  }

  &__badges {
    position: absolute;
    top: 5px;
    right: 5px;
    left: 5px;
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 4px;
    pointer-events: none;
  }

  // ⚠ 角标盖在任意明暗素材上，用高不透明度的 --surface-overlay 保证深浅主题可读性
  &__badge {
    border-color: var(--border-default);
    background: var(--surface-overlay);
    color: var(--text-primary);
    backdrop-filter: blur(4px);

    &--info {
      border-color: rgba(var(--state-info-rgb), 0.45);
      color: var(--state-info-on-surface);
    }
  }

  &__eye {
    position: absolute;
    right: 6px;
    bottom: 6px;
    display: grid;
    width: 24px;
    height: 24px;
    place-items: center;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-sm);
    background: var(--surface-overlay);
    color: var(--text-primary);
    opacity: 0;
    transition: opacity var(--motion-fast) ease;

    @media (hover: none) {
      opacity: 0.85;
    }
  }

  &__info {
    display: grid;
    padding: 7px 2px 6px;
    gap: 2px;
  }

  &.is-icon &__info {
    padding: 6px 2px 4px;
  }

  &__name {
    margin: 0;
    overflow: hidden;
    color: var(--text-primary);
    font-size: var(--font-size-compact);
    font-weight: 600;
    line-height: var(--line-height-heading);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__meta {
    display: flex;
    align-items: center;
    margin: 0;
    gap: 6px;
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
    line-height: var(--line-height-body);
  }

  &__footer {
    display: flex;
    flex-wrap: nowrap;
    align-items: center;
    justify-content: space-between;
    margin-top: auto;
    padding: 4px 0 0 2px;
    border-top: 1px solid var(--border-subtle);
    gap: 6px;
  }
}
</style>
