<script setup lang="ts">
/**
 * @fileoverview 外观预设缩略图选择器，按当前画布主题预览并切换预设。
 */
import type { ConfigPreset, ModuleManifest } from '@dt/contracts'
import { DtIcon, DtTooltip } from '@dt/ui'
import { computed, defineAsyncComponent, ref } from 'vue'

import { presetHelp } from '@/features/dashboard/configForm'
import { useDashboardTheme } from '@/features/dashboard/useDashboardTheme'

const props = defineProps<{
  manifest: ModuleManifest
  presets: readonly ConfigPreset[]
  config: Record<string, unknown>
  active: ReadonlySet<string>
}>()
const emit = defineEmits<{ select: [preset: ConfigPreset] }>()
const host = ref<HTMLElement | null>(null)
useDashboardTheme(host)
const renderer = computed(() => {
  const load = props.manifest.component
  return defineAsyncComponent(async () => (await load()).default)
})
</script>

<template>
  <section ref="host" class="dt-preset-gallery" aria-label="外观预设">
    <DtTooltip
      v-for="preset in presets"
      :key="preset.id"
      v-slot="{ describedby }"
      :content="presetHelp(preset, manifest.contentKeys ?? [])"
    >
      <div
        class="dt-preset-gallery__tile"
        :class="{ 'is-selected': active.has(preset.id) }"
      >
        <div class="dt-preset-gallery__sample" aria-hidden="true" inert>
          <div class="dt-preset-gallery__canvas">
            <component
              :is="renderer"
              :config="{ ...config, ...preset.config }"
              :values="{}"
            />
          </div>
        </div>
        <button
          type="button"
          class="dt-preset-gallery__button"
          :aria-pressed="active.has(preset.id)"
          :aria-describedby="describedby"
          @click="emit('select', preset)"
        >
          {{ preset.label }}
          <DtIcon v-if="active.has(preset.id)" name="check" :size="12" />
        </button>
      </div>
    </DtTooltip>
  </section>
</template>

<style scoped lang="scss">
.dt-preset-gallery {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 7rem), 1fr));
  gap: 6px;
}
.dt-preset-gallery__tile {
  position: relative;
  width: 100%;
  min-width: 0;
  border: 1px solid var(--border-default);
  border-radius: var(--radius-md);
  background: var(--surface-base);
  color: var(--text-secondary);

  &:hover,
  &:focus-within,
  &.is-selected {
    border-color: var(--accent-on-surface);
    color: var(--text-primary);
  }
}
.dt-preset-gallery__sample {
  position: relative;
  height: 2rem;
  margin: 3px 3px 0;
  overflow: hidden;
  border-radius: var(--radius-sm);
}
.dt-preset-gallery__canvas {
  position: absolute;
  inset: 0 auto auto 0;
  width: 400%;
  height: 400%;
  transform: scale(0.25);
  transform-origin: top left;
}
.dt-preset-gallery__button {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 4px;
  width: 100%;
  padding: 4px 8px 6px;
  color: inherit;
  font-size: var(--font-size-caption);
  cursor: pointer;

  &::after {
    position: absolute;
    inset: 0;
    border-radius: var(--radius-md);
    content: '';
  }

  &:focus-visible::after {
    outline: 2px solid var(--border-focus);
    outline-offset: 1px;
  }
}
</style>
