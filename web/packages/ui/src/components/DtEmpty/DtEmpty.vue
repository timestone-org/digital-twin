<script setup lang="ts">
/** @fileoverview 空状态提示组件，支持块级与行内两种展示形态。 */
import { computed } from 'vue'
import DtIcon from '../DtIcon/DtIcon.vue'

const props = withDefaults(
  defineProps<{
    icon?: string | undefined
    title?: string | undefined
    hint?: string | undefined
    /** 展示形态，支持块级与行内。 */
    size?: 'block' | 'inline'
  }>(),
  {
    title: '暂无数据',
    size: 'block',
  },
)

const isInline = computed(() => props.size === 'inline')
/** 块级形态默认显示警示图标，行内形态仅在显式指定时显示图标。 */
const iconName = computed(
  () => props.icon ?? (isInline.value ? undefined : 'alert-circle'),
)
const iconPx = computed(() => (isInline.value ? 12 : 26))
</script>

<template>
  <div class="dt-empty" :class="{ 'dt-empty--inline': isInline }">
    <DtIcon
      v-if="iconName"
      :name="iconName"
      :size="iconPx"
      class="dt-empty__icon"
    />
    <p class="dt-empty__title">{{ props.title }}</p>
    <p v-if="props.hint" class="dt-empty__hint">{{ props.hint }}</p>
    <slot />
  </div>
</template>

<style scoped lang="scss">
.dt-empty {
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 8px;
  padding: 40px 16px;
  text-align: center;
  overflow-wrap: anywhere;

  &:not(.dt-empty--inline) {
    .dt-empty__icon {
      color: var(--accent-on-surface);
      opacity: 0.8;
      margin-bottom: 4px;
    }

    .dt-empty__title {
      color: var(--text-title);
      font-weight: 600;
    }

    .dt-empty__hint {
      max-width: 32em;
      text-wrap: pretty;
    }
  }

  &__icon {
    color: var(--text-disabled);
  }

  &__title {
    margin: 0;
    font-size: var(--font-size-body);
    color: var(--text-secondary);
  }

  &__hint {
    margin: 0;
    font-size: var(--font-size-caption);
    color: var(--text-disabled);
  }

  &--inline {
    flex-direction: row;
    gap: 6px;
    padding: 0;
    text-align: left;

    .dt-empty__title {
      font-size: var(--font-size-caption);
    }
  }
}
</style>
