<script setup lang="ts">
/**
 * @fileoverview 画布上的一格：只读预览 + 节点拖拽面。
 * 选中描边与 8 向缩放手柄由独立的顶层 `CanvasSelectionOverlay` 渲染，避免抬升本体层级；
 * 指针的算术全在上层，本组件只把原始事件转上去。
 * ⚠ 预览整块 `pointer-events: none`：不关的话模块自己的按钮会吃掉 pointerdown，
 * 表现是「有些模块拖不动」，而拖不动的是哪几个取决于它们内部长什么样。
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
    /**
     * 大屏级卡片外观缺省。
     * ⚠ 不传的话设计态与运行态两套观感：右栏改边框 / 标题条只有预览页看得见，
     * 画布上纹丝不动，用户读到的是「配了没生效」。
     */
    cardChrome: CardChrome
    isSelected: boolean
    isLocked?: boolean
    /** 被钉住的那条边；不钉位为 null。 */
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

/**
 * 设计态预览：清单声明的演示配置只铺没配过的键，不落库、不参与保存。
 * ⚠ 声明了内容键的模块只铺内容键：观感键的演示值会盖过 schema 缺省，
 * 画布上与运行态就长成两个样子。
 */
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

// ⚠ 见文件头：模块自己的交互会吃掉 pointerdown，整块关掉指针事件
.dt-node__module {
  pointer-events: none;
}

.dt-node__surface {
  cursor: move;
}

// 钉位节点只能改高，拖动面不给「可移动」的暗示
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
