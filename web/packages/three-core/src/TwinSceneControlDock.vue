<script setup lang="ts">
/** @fileoverview 场景查看控件的布局与运行态读数牌开关。 */
import { DtButton } from '@dt/ui'
import TwinSceneTools from './TwinSceneTools.vue'
import TwinStructurePanel from './TwinStructurePanel.vue'
import TwinViewpointBar from './TwinViewpointBar.vue'
import TwinRoamControls from './TwinRoamControls.vue'
import type { StructureTree } from './useStructureTree'
import type { RoamTourController } from './useRoamTour'
import type { ViewpointSwitch } from './useViewpointSwitch'
import type { TwinViewpointSwitcher } from '@dt/twin-config'

defineProps<{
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
</script>
<template>
  <div
    v-if="
      layout.enabled ||
      tree ||
      viewpoints.items.value.length ||
      roam.showControls.value ||
      (layout.bottom && hasPanels)
    "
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
      @toggle="roam.toggle()"
      @next="roam.next()"
      @prev="roam.prev()"
    />
    <DtButton
      v-if="layout.bottom && hasPanels"
      size="sm"
      variant="soft"
      data-test="toggle-world-panels"
      :pressed="showPanels"
      @click="emit('toggle')"
    >
      {{ showPanels ? '隐藏模型信息牌' : '显示模型信息牌' }}
    </DtButton>
  </div>
</template>
<style scoped lang="scss">
.twin-scene__controls {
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
.twin-scene__controls--bottom :deep(.twin-viewpoints),
.twin-scene__controls--bottom :deep(.twin-roam) {
  position: static;
  transform: none;
  max-height: min(60vh, 26rem);
  overflow: auto;
}
.twin-scene__controls--bottom :deep(.twin-viewpoints) {
  margin-left: auto;
}
</style>
