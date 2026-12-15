<script setup lang="ts">
/**
 * @fileoverview 运行态场景控制坞里的轻量模型特效快捷面板：切换材质主题、X-Ray 透视与特效图层。
 */
import { DtButton, DtSwitch } from '@dt/ui'
import { ref } from 'vue'

import type { ModelEffectDockController } from './useModelEffect'

defineProps<{
  controller: ModelEffectDockController
  inline?: boolean
}>()

const open = ref(false)
</script>

<template>
  <div
    v-if="controller.visible.value"
    class="twin-effect-ctl"
    :class="{ 'twin-effect-ctl--inline': inline }"
  >
    <div
      v-if="open"
      class="twin-effect-ctl__panel"
      role="region"
      aria-label="模型特效控制"
    >
      <div
        v-if="controller.activeScenario.value !== null"
        class="twin-effect-ctl__scenario"
      >
        <div class="twin-effect-ctl__scenario-head">
          <span
            class="twin-effect-ctl__dot"
            aria-hidden="true"
            :style="{ background: controller.activeScenario.value.color }"
          />
          <span class="twin-effect-ctl__scenario-name">
            {{ controller.activeScenario.value.label }}
          </span>
          <span class="twin-effect-ctl__scenario-tag">自动场景</span>
        </div>
        <p
          v-if="controller.activeScenario.value.description"
          class="twin-effect-ctl__scenario-desc"
        >
          {{ controller.activeScenario.value.description }}
        </p>
      </div>

      <div
        v-if="controller.themes.value.length > 0"
        class="twin-effect-ctl__group"
      >
        <span class="twin-effect-ctl__title">材质主题</span>
        <div class="twin-effect-ctl__themes">
          <DtButton
            v-for="theme in controller.themes.value"
            :key="theme.key"
            size="sm"
            variant="ghost"
            :pressed="controller.activeTheme.value === theme.key"
            @click="controller.setTheme(theme.key)"
          >
            <span
              class="twin-effect-ctl__swatch"
              aria-hidden="true"
              :style="{ background: theme.swatch }"
            />
            {{ theme.label }}
          </DtButton>
        </div>
      </div>

      <div v-if="controller.hasXray.value" class="twin-effect-ctl__group">
        <DtSwitch
          :model-value="controller.xray.value"
          label="透视外壳（X-Ray）"
          size="sm"
          @update:model-value="controller.toggleXray()"
        />
      </div>

      <div
        v-if="controller.layers.value.length > 0"
        class="twin-effect-ctl__group"
      >
        <span class="twin-effect-ctl__title">特效图层</span>
        <div class="twin-effect-ctl__layers">
          <DtSwitch
            v-for="layer in controller.layers.value"
            :key="layer.key"
            :model-value="layer.enabled"
            :label="layer.label"
            size="sm"
            @update:model-value="controller.toggleLayer(layer.key)"
          />
        </div>
      </div>
    </div>

    <DtButton
      class="twin-effect-ctl__trigger"
      size="sm"
      icon="sparkles"
      :pressed="open"
      data-test="toggle-model-effects"
      :title="open ? undefined : '切换模型特效主题、透视和图层'"
      @click="open = !open"
    >
      <span
        v-if="controller.activeScenario.value !== null"
        class="twin-effect-ctl__dot"
        aria-hidden="true"
        :style="{ background: controller.activeScenario.value.color }"
      />
      {{ controller.activeScenario.value?.label ?? '模型特效' }}
    </DtButton>
  </div>
</template>

<style scoped lang="scss">
.twin-effect-ctl {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 3;
  display: inline-flex;
  align-items: center;
  pointer-events: auto;

  &--inline {
    position: relative;
    right: auto;
    bottom: auto;
  }

  &__panel {
    position: absolute;
    right: 0;
    bottom: calc(100% + 8px);
    z-index: 4;
    display: flex;
    flex-direction: column;
    gap: 10px;
    width: 15.5rem;
    padding: 12px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background: var(--surface-overlay);
    box-shadow: var(--fx-shadow-modal);
    backdrop-filter: blur(12px);
  }

  &__scenario {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding-bottom: 8px;
    border-bottom: 1px solid var(--border-subtle);
  }

  &__scenario-head {
    display: flex;
    align-items: center;
    gap: 6px;
  }

  &__scenario-name {
    color: var(--text-primary);
    font-size: var(--font-size-caption);
    font-weight: 600;
  }

  &__scenario-tag {
    margin-left: auto;
    color: var(--text-secondary);
    font-size: 11px;
  }

  &__scenario-desc {
    margin: 0;
    color: var(--text-secondary);
    font-size: 11px;
    line-height: 1.4;
  }

  &__dot {
    display: inline-block;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    flex-shrink: 0;
    border: 1px solid var(--border-strong);
  }

  &__group {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }

  &__title {
    color: var(--text-secondary);
    font-size: var(--font-size-caption);
    font-weight: 600;
  }

  &__themes {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  &__swatch {
    display: inline-block;
    width: 10px;
    height: 10px;
    border-radius: 50%;
    border: 1px solid var(--border-strong);
  }

  &__layers {
    display: flex;
    flex-direction: column;
    gap: 6px;
  }
}
</style>
