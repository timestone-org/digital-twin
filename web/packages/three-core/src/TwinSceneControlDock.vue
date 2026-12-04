<script setup lang="ts">
/** @fileoverview 场景查看控件的布局与运行态读数牌开关。 */
import { DtButton } from '@dt/ui'
import { computed } from 'vue'
import TwinSceneTools from './TwinSceneTools.vue'
import TwinStructurePanel from './TwinStructurePanel.vue'
import TwinViewpointBar from './TwinViewpointBar.vue'
import TwinRoamControls from './TwinRoamControls.vue'
import type { StructureTree } from './useStructureTree'
import type { RoamTourController } from './useRoamTour'
import type { ViewpointSwitch } from './useViewpointSwitch'
import type { TwinViewpointSwitcher } from '@dt/twin-config'

const props = defineProps<{
  layout: { enabled: boolean; bottom: boolean; collapsed: boolean }
  tree: StructureTree | null
  viewpoints: ViewpointSwitch
  switcher: TwinViewpointSwitcher
  roam: RoamTourController
  ready: boolean
  hasPanels: boolean
  showPanels: boolean
}>()
const emit = defineEmits<{ toggle: []; restore: [] }>()
const hasNavigation = computed(
  () =>
    props.viewpoints.items.value.length > 0 ||
    props.roam.showControls.value ||
    (props.layout.bottom && props.hasPanels),
)
</script>
<template>
  <div
    v-if="layout.enabled || tree || hasNavigation"
    class="twin-scene__controls"
    :class="{ 'twin-scene__controls--bottom': layout.bottom }"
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
      :role="layout.bottom ? 'group' : undefined"
      :aria-label="layout.bottom ? '场景操作' : undefined"
    >
      <TwinViewpointBar
        v-if="viewpoints.items.value.length > 0"
        :items="viewpoints.items.value"
        :active-id="viewpoints.activeId.value"
        :mode="switcher.mode"
        :keyboard="switcher.keyboard"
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
  flex: 0 1 19rem;
  min-width: min(12rem, 100%);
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
</style>
