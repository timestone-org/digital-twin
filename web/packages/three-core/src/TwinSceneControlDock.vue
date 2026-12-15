<script setup lang="ts">
/** @fileoverview 场景查看控件的布局与运行态读数牌开关。 */
import { DtButton } from '@dt/ui'
import { computed } from 'vue'
import TwinSceneTools from './TwinSceneTools.vue'
import TwinStructurePanel from './TwinStructurePanel.vue'
import TwinViewpointBar from './TwinViewpointBar.vue'
import TwinRoamControls from './TwinRoamControls.vue'
import TwinEffectControls from './modelEffects/TwinEffectControls.vue'
import type { ModelEffectDockController } from './modelEffects/useModelEffect'
import type { SceneToolsLayout } from './panelVisibility'
import type { StructureTree } from './useStructureTree'
import type { RoamTourController } from './useRoamTour'
import type { ViewpointSwitch } from './useViewpointSwitch'
import type { TwinViewpointSwitcher } from '@dt/twin-config'

const props = defineProps<{
  layout: SceneToolsLayout
  tree: StructureTree | null
  viewpoints: ViewpointSwitch
  switcher: TwinViewpointSwitcher
  roam: RoamTourController
  ready: boolean
  hasPanels: boolean
  showPanels: boolean
  modelEffects?: ModelEffectDockController | undefined
}>()
const emit = defineEmits<{ toggle: []; restore: [] }>()
const hasEffects = computed(() => props.modelEffects?.visible.value === true)
const hasNavigation = computed(
  () =>
    props.viewpoints.items.value.length > 0 ||
    props.roam.showControls.value ||
    hasEffects.value ||
    (props.layout.bottom && props.hasPanels),
)
const isCentered = computed(
  () =>
    props.layout.bottom &&
    props.layout.centered === true &&
    (props.layout.enabled || hasNavigation.value),
)
</script>
<template>
  <div
    v-if="layout.enabled || tree || hasNavigation"
    class="twin-scene__controls"
    :class="{
      'twin-scene__controls--bottom': layout.bottom,
      'twin-scene__controls--centered': isCentered,
    }"
    :role="isCentered ? 'group' : undefined"
    :aria-label="isCentered ? '场景操作' : undefined"
  >
    <TwinSceneTools
      v-if="layout.enabled"
      :data-dashboard-control-corner="
        layout.bottom ? 'bottom-left' : 'top-left'
      "
      :collapsed="layout.collapsed"
      :ready="ready"
      @restore="emit('restore')"
    />
    <TwinStructurePanel v-if="tree" :tree="tree" />
    <div
      v-if="hasNavigation"
      class="twin-scene__navigation"
      :class="{
        'twin-scene__navigation--dock': layout.bottom,
        'twin-scene__navigation--list':
          switcher.mode === 'buttons' && viewpoints.items.value.length > 0,
      }"
      data-test="twin-scene-toolbar"
      :role="layout.bottom && !isCentered ? 'group' : undefined"
      :aria-label="layout.bottom && !isCentered ? '场景操作' : undefined"
    >
      <TwinViewpointBar
        v-if="viewpoints.items.value.length > 0"
        :items="viewpoints.items.value"
        :active-id="viewpoints.activeId.value"
        :mode="switcher.mode"
        :keyboard="switcher.keyboard"
        :dropdown-width="switcher.dropdownWidth"
        :menu-width="switcher.menuWidth"
        :placement="layout.bottom ? 'top' : 'bottom'"
        @pick="viewpoints.switchTo($event)"
      />
      <TwinRoamControls
        v-if="roam.showControls.value"
        :playing="roam.playing.value"
        :inline="layout.bottom"
        @toggle="roam.toggle()"
        @next="roam.next()"
        @prev="roam.prev()"
      />
      <TwinEffectControls
        v-if="modelEffects !== undefined"
        :controller="modelEffects"
        :inline="layout.bottom"
      />
      <DtButton
        v-if="layout.bottom && hasPanels"
        class="twin-scene__panel-toggle"
        size="sm"
        data-test="toggle-world-panels"
        :icon="showPanels ? 'eye' : 'eye-off'"
        :pressed="showPanels"
        :title="showPanels ? '隐藏模型信息牌' : '显示模型信息牌'"
        @click="emit('toggle')"
      >
        信息牌
      </DtButton>
    </div>
  </div>
</template>
<style scoped lang="scss">
@layer components {
  :global(.twin-scene:has(> .twin-scene__controls--centered > .twin-tools)) {
    container-type: size;
  }
}

.twin-scene__controls,
.twin-scene__navigation {
  display: contents;
}
.twin-scene__controls--bottom {
  position: absolute;
  z-index: 2;
  inset: auto 12px var(--twin-bottom-inset, 12px);
  display: flex;
  align-items: flex-end;
  gap: 8px;
  pointer-events: none;
}
.twin-scene__controls--bottom > :deep(*) {
  pointer-events: auto;
}
.twin-scene__controls--bottom :deep(.twin-tools),
.twin-scene__controls--bottom :deep(.twin-structure),
.twin-scene__navigation--dock :deep(.twin-viewpoints) {
  position: static;
  transform: none;
  max-height: min(60vh, 26rem);
  overflow: auto;
}
.twin-scene__navigation--dock {
  --ctl-h-sm: var(--twin-dock-control-height, 40px);
  --ctl-fs-sm: 14px;
  --ctl-r-sm: var(--radius-md);

  display: flex;
  align-items: center;
  justify-content: flex-end;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
  max-width: 100%;
  margin-inline-start: auto;
  padding: var(--twin-dock-padding, 5px);
  background: var(--surface-overlay);
  border: 1px solid var(--border-default);
  border-radius: var(--radius-lg);
  box-shadow: var(--fx-shadow-modal);
}
.twin-scene__navigation--dock :deep(.twin-viewpoints--dropdown) {
  flex: 0 1 var(--viewpoint-dropdown-width, 19rem);
  width: var(--viewpoint-dropdown-width, 19rem);
  min-width: min(var(--viewpoint-dropdown-width, 12rem), 100%);
  max-width: 100%;
  overflow: visible;
}
.twin-scene__navigation--dock.twin-scene__navigation--list {
  align-items: flex-end;
  padding: 0;
  background: transparent;
  border: 0;
  box-shadow: none;
}
.twin-scene__panel-toggle {
  min-width: 112px;
}

.twin-scene__controls--centered {
  --twin-centered-control-height: var(--ctl-h-sm);

  width: max-content;
  max-width: calc(100% - 24px);
  margin-inline: auto;
  justify-content: center;
  flex-wrap: wrap;

  .twin-scene__navigation--dock {
    --ctl-h-sm: var(--twin-centered-control-height);

    flex-wrap: nowrap;
    margin-inline-start: 0;
    justify-content: center;
    padding: 0;
    background: transparent;
    border: 0;
    box-shadow: none;
  }

  .twin-scene__navigation--dock :deep(.twin-viewpoints--dropdown) {
    flex: 0 1 auto;
    width: var(--viewpoint-dropdown-width, max-content);
    min-width: min(var(--viewpoint-dropdown-width, 8rem), 100%);
    max-width: min(var(--viewpoint-dropdown-width, 11rem), 100%);
  }

  :deep(.twin-tools) {
    width: max-content;
    max-width: 100%;
    overflow: visible;
    background: transparent;
    border: 0;
    box-shadow: none;
    backdrop-filter: none;
  }

  :deep(.twin-tools .dt-disclosure__summary) {
    box-sizing: border-box;
    min-height: var(--twin-centered-control-height);
    border-radius: var(--radius-md);
  }

  :deep(.twin-tools > .dt-disclosure__body) {
    position: absolute;
    inset: auto auto calc(100% + 6px) 50%;
    box-sizing: border-box;
    width: min(16.75rem, calc(100cqw - 24px));
    // 100% 是整个操作栏的高度，换行也计入实际占用。
    max-height: min(
      60vh,
      26rem,
      max(0px, calc(100cqh - 100% - var(--twin-bottom-inset, 12px) - 14px))
    );
    padding: 8px;
    overflow: auto;
    transform: translateX(-50%);
    background: var(--surface-overlay);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    box-shadow: var(--fx-shadow-modal);
  }

  &:not(:has(.twin-structure, .twin-scene__navigation--list)) {
    align-items: center;
    padding: 3px 4px;
    background: var(--surface-overlay);
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    box-shadow: var(--fx-shadow-modal);
  }
}
</style>
