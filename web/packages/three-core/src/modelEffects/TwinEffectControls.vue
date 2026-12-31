<script setup lang="ts">
/** @fileoverview 运行态模型特效快捷控制面板，提供材质主题、外壳透视与特效图层切换。 */
import { DtButton, DtIcon, DtSwitch } from '@dt/ui'
import { onBeforeUnmount, onMounted, ref } from 'vue'

import type { ModelEffectDockController } from './useModelEffect'

defineProps<{
  controller: ModelEffectDockController
  inline?: boolean
}>()

const open = ref(false)
const rootEl = ref<HTMLElement | null>(null)

/**
 * 点击面板外部时收起特效控制面板。
 * @param event 指针按下事件
 */
function onDocumentPointerDown(event: PointerEvent): void {
  if (!open.value) return
  const host = rootEl.value
  if (host === null || !(event.target instanceof Node)) return
  if (!host.contains(event.target)) open.value = false
}

/**
 * 按下 Esc 键时收起特效控制面板。
 * @param event 键盘按下事件
 */
function onDocumentKeydown(event: KeyboardEvent): void {
  if (open.value && event.key === 'Escape') open.value = false
}

onMounted(() => {
  document.addEventListener('pointerdown', onDocumentPointerDown)
  document.addEventListener('keydown', onDocumentKeydown)
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocumentPointerDown)
  document.removeEventListener('keydown', onDocumentKeydown)
})
</script>

<template>
  <div
    v-if="controller.visible.value"
    ref="rootEl"
    class="twin-effect-ctl"
    :class="{ 'twin-effect-ctl--inline': inline }"
  >
    <div
      v-if="open"
      class="twin-effect-ctl__panel"
      role="region"
      aria-label="模型特效控制"
    >
      <div class="twin-effect-ctl__header">
        <span class="twin-effect-ctl__title">模型特效控制</span>
        <DtButton
          v-if="controller.hasManualOverride.value"
          size="sm"
          variant="ghost"
          data-test="reset-model-effects"
          @click="controller.resetOverrides()"
        >
          恢复自动
        </DtButton>
      </div>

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
          <span class="twin-effect-ctl__scenario-tag">自动工况</span>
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
          label="外壳透视（X-Ray）"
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
          <div
            v-for="layer in controller.layers.value"
            :key="layer.key"
            class="twin-effect-ctl__layer-row"
            :title="layer.status === 'error' ? layer.error : undefined"
          >
            <DtSwitch
              :model-value="layer.status === 'error' ? false : layer.enabled"
              :label="layer.label"
              :disabled="layer.status === 'error'"
              size="sm"
              @update:model-value="controller.toggleLayer(layer.key)"
            />
            <span
              v-if="layer.status === 'error'"
              class="twin-effect-ctl__err"
              data-test="layer-error-badge"
            >
              异常
            </span>
          </div>
        </div>
      </div>
    </div>

    <DtButton
      class="twin-effect-ctl__trigger"
      size="sm"
      icon="sparkles"
      :pressed="open"
      :aria-expanded="open"
      data-test="toggle-model-effects"
      :title="open ? '收起模型特效控制' : '切换模型特效主题、透视和图层'"
      @click="open = !open"
    >
      <span
        v-if="controller.activeScenario.value !== null"
        class="twin-effect-ctl__dot"
        aria-hidden="true"
        :style="{ background: controller.activeScenario.value.color }"
      />
      <span class="twin-effect-ctl__trigger-text">
        {{ controller.activeScenario.value?.label ?? '模型特效' }}
      </span>
      <DtIcon
        class="twin-effect-ctl__chevron"
        :name="open ? 'chevron-up' : 'chevron-down'"
        :size="14"
      />
    </DtButton>
  </div>
</template>

<style scoped lang="scss">
.twin-effect-ctl {
  position: absolute;
  right: 12px;
  bottom: max(
    var(--twin-bottom-inset, 12px),
    var(--twin-public-bottom-inset, 12px)
  );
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
    width: 16rem;
    max-height: min(65vh, 24rem);
    max-height: min(65cqh, 24rem);
    overflow-y: auto;
    padding: 12px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background: var(--surface-overlay);
    box-shadow: var(--fx-shadow-modal);
    backdrop-filter: blur(12px);
  }

  &__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border-subtle);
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
    font-size: var(--font-size-body);
    font-weight: 600;
  }

  &__scenario-tag {
    margin-left: auto;
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
  }

  &__scenario-desc {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--font-size-compact);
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
    font-size: var(--font-size-compact);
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

  &__layer-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 8px;
  }

  &__err {
    flex-shrink: 0;
    padding: 1px 6px;
    border: 1px solid var(--state-danger);
    border-radius: var(--radius-pill);
    color: var(--state-danger-on-surface);
    font-size: var(--font-size-compact);
  }

  &__chevron {
    margin-left: 2px;
    opacity: 0.8;
  }
}

@container (max-width: 520px) {
  .twin-effect-ctl {
    &__panel {
      width: min(15rem, calc(100cqw - 24px));
    }

    &__trigger-text {
      display: none;
    }
  }
}

@container (min-width: 2400px) {
  .twin-effect-ctl {
    right: 24px;
    bottom: max(
      var(--twin-bottom-inset, 24px),
      var(--twin-public-bottom-inset, 24px)
    );

    &__panel {
      width: 22rem;
      padding: 16px;
      gap: 14px;
    }

    &__title,
    &__scenario-name,
    &__scenario-tag,
    &__scenario-desc,
    &__err {
      font-size: var(--font-size-section);
    }
  }
}
</style>
