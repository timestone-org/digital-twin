<script setup lang="ts">
/**
 * @fileoverview 画布单个节点的预览容器，负责渲染模块内容并转发拖拽与右键交互事件。
 */
import type { CardChrome, DashboardNodePayload } from '@dt/contracts'
import { ModuleRenderer, type GetModuleManifest } from '@dt/runtime'
import { DtIcon } from '@dt/ui'
import { computed, type CSSProperties } from 'vue'

import type { EditorFrame } from '@/features/dashboard/editorLayout'
import type { PinnedEdge } from '@/features/dashboard/moduleLibrary'

const props = withDefaults(
  defineProps<{
    frame: EditorFrame
    node: DashboardNodePayload
    getManifest: GetModuleManifest
    /** 大屏级卡片外观缺省配置。 */
    cardChrome: CardChrome
    isSelected: boolean
    isLocked?: boolean
    /** 节点钉住的边缘方向，未钉位时为空。 */
    pinnedEdge: PinnedEdge
    zIndex: number
  }>(),
  { isLocked: false },
)

const emit = defineEmits<{
  grab: [event: PointerEvent]
  menu: [event: MouseEvent]
}>()

const boxStyle = computed<CSSProperties>(() => ({
  left: `${props.frame.left}px`,
  top: `${props.frame.top}px`,
  width: `${props.frame.width}px`,
  height: `${props.frame.height}px`,
  zIndex: props.zIndex,
}))

const manifest = computed(() => props.getManifest(props.node.moduleType))
const nodeConfig = computed(() => props.node.configJson)

const config = computed<Record<string, unknown>>(() => {
  const demo = manifest.value?.preview?.config ?? {}
  const content = manifest.value?.contentKeys
  const shown =
    content === undefined
      ? demo
      : Object.fromEntries(
          Object.entries(demo).filter(([key]) => content.includes(key)),
        )
  return { ...shown, ...nodeConfig.value }
})
</script>

<template>
  <div
    class="dt-node absolute"
    :class="{
      'dt-node--selected': isSelected,
      'dt-node--pinned': pinnedEdge !== null,
      'dt-node--locked': isLocked,
    }"
    :style="boxStyle"
  >
    <ModuleRenderer
      class="dt-node__module"
      :module-type="node.moduleType"
      :card-chrome="cardChrome"
      :config="config"
      :bindings="node.bindings"
      :node-id="node.id"
      :get-manifest="getManifest"
    />
    <div
      v-if="!isLocked"
      class="dt-node__surface absolute inset-0"
      @pointerdown="emit('grab', $event)"
      @contextmenu.prevent.stop="emit('menu', $event)"
    ></div>
    <span
      v-else
      class="dt-node__lock-badge"
      aria-label="已锁定"
      data-test="node-lock-badge"
    >
      <DtIcon name="lock" :size="11" />
    </span>
  </div>
</template>

<style scoped lang="scss">
.dt-node {
  outline: 1px dashed transparent;
}

.dt-node--locked {
  pointer-events: none;
}

.dt-node__module {
  pointer-events: none;
}

.dt-node__surface {
  cursor: move;
}

.dt-node--pinned .dt-node__surface {
  cursor: default;
}

.dt-node__lock-badge {
  position: absolute;
  right: 6px;
  bottom: 6px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 20px;
  height: 20px;
  border: 1px solid var(--state-warning);
  border-radius: var(--radius-sm);
  background: var(--surface-overlay);
  color: var(--state-warning-on-surface);
  pointer-events: none;
}
</style>
