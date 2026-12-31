<script setup lang="ts">
/** @fileoverview 通用卡片容器组件，提供标题栏、操作区、页脚与可选四角角标。 */
import DtIcon from '../DtIcon/DtIcon.vue'

withDefaults(
  defineProps<{
    title?: string | undefined
    subtitle?: string | undefined
    /** 标题前的图标名。 */
    icon?: string | undefined
    /** 是否显示四角角标。 */
    corners?: boolean | undefined
    padding?: 'none' | 'sm' | 'md' | undefined
  }>(),
  { corners: false, padding: 'md' },
)
</script>

<template>
  <section class="dt-card" :class="[`dt-card--pad-${padding}`]">
    <template v-if="corners">
      <span
        v-for="corner in ['tl', 'tr', 'bl', 'br']"
        :key="corner"
        class="dt-card__corner"
        :class="`dt-card__corner--${corner}`"
        aria-hidden="true"
      />
    </template>

    <header v-if="title || $slots.header || $slots.actions" class="dt-card__hd">
      <slot name="header">
        <div class="dt-card__titles">
          <h2 v-if="title" class="dt-card__title">
            <DtIcon v-if="icon" :name="icon" :size="16" />
            {{ title }}
          </h2>
          <p v-if="subtitle" class="dt-card__subtitle">{{ subtitle }}</p>
        </div>
      </slot>
      <div v-if="$slots.actions" class="dt-card__actions">
        <slot name="actions" />
      </div>
    </header>

    <slot />

    <footer v-if="$slots.footer" class="dt-card__ft">
      <slot name="footer" />
    </footer>
  </section>
</template>

<style scoped lang="scss">
.dt-card {
  position: relative;
  background: var(--card-bg);
  border: 1px solid var(--card-border);
  border-radius: var(--card-radius);
  transition:
    border-color var(--fx-transition),
    box-shadow var(--fx-transition);

  &--pad-none {
    padding: 0;
  }

  &--pad-sm {
    padding: 12px;
  }

  &--pad-md {
    padding: 20px;
  }

  &__hd {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 12px;

    &:last-child {
      margin-bottom: 0;
    }
  }

  &__titles {
    align-self: center;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  &__title {
    display: flex;
    align-items: center;
    gap: 8px;
    margin: 0;
    font-family: var(--font-display);
    font-size: var(--font-size-section);
    line-height: var(--line-height-heading);
    font-weight: 600;
    color: var(--text-title);

    > .dt-icon {
      color: var(--accent-on-surface);
    }
  }

  &__subtitle {
    margin: 4px 0 0;
    font-size: var(--font-size-caption);
    line-height: var(--line-height-body);
    color: var(--text-disabled);
  }

  &__actions {
    display: flex;
    flex-shrink: 0;
    max-width: 100%;
    flex-wrap: wrap;
    align-items: center;
    gap: 4px;
  }

  &__ft {
    margin-top: 12px;
    font-size: var(--font-size-caption);
    color: var(--text-disabled);
  }

  &__corner {
    position: absolute;
    display: var(--card-corner-display);
    box-sizing: border-box;
    width: 10px;
    height: 10px;
    box-shadow: 0 0 var(--card-corner-glow) var(--card-corner-color);
    opacity: 0.9;
    pointer-events: none;

    &--tl {
      top: 0;
      left: 0;
    }

    &--tr {
      top: 0;
      right: 0;
    }

    &--bl {
      bottom: 0;
      left: 0;
    }

    &--br {
      right: 0;
      bottom: 0;
    }
  }
}
</style>
