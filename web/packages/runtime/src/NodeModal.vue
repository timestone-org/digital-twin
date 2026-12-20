<script setup lang="ts">
/**
 * @fileoverview 节点弹窗浮层，在舞台内以弹窗形式展示指定节点及其子树，支持关闭按钮、Esc 退出与键盘焦点约束。
 */
import { computed, ref, useId } from 'vue'
import type { CardChrome, DashboardNodeView } from '@dt/contracts'
import { DtIcon } from '@dt/ui'

import NodeTree from './NodeTree.vue'
import { buildModalSubtree, type GetModuleManifest } from './nodeTree'
import { useFocusTrap } from './useFocusTrap'
import type { DesignSize } from './dashboardGeometry'

const props = defineProps<{
  /** 大屏全部节点列表。 */
  nodes: readonly DashboardNodeView[]
  /** 弹窗展示的目标根节点标识。 */
  rootId: string
  /** 弹窗标题，为空时不显示标题栏。 */
  title?: string
  /** 舞台设计尺寸。 */
  design: DesignSize
  getManifest: GetModuleManifest
  /** 大屏级默认卡片外观。 */
  cardChrome?: CardChrome | undefined
}>()

const emit = defineEmits<{ close: [] }>()

const STAGE_MARGIN = 48 // 弹窗与舞台边缘的最小留白像素
const TITLE_H = 40 // 弹窗标题栏高度像素

const autoId = useId()
const titleId = computed(() => `dt-node-modal-${autoId}-title`)

const subtree = computed(() =>
  buildModalSubtree(props.nodes, props.rootId, props.getManifest),
)
const root = computed(() => subtree.value[0] ?? null)
const hasTitle = computed(() => (props.title ?? '') !== '')

const contentStyle = computed(() => {
  const box = root.value?.box
  if (box === undefined) {
    return { width: '0px', height: '0px', overflow: 'hidden' }
  }
  const maxW = Math.max(120, props.design.width - STAGE_MARGIN * 2)
  const maxH = Math.max(
    120,
    props.design.height - STAGE_MARGIN * 2 - (hasTitle.value ? TITLE_H : 0),
  )
  return {
    width: `${Math.min(box.w, maxW)}px`,
    height: `${Math.min(box.h, maxH)}px`,
    overflow: box.w > maxW || box.h > maxH ? 'auto' : 'hidden',
  }
})

const contentDesign = computed<DesignSize>(() => ({
  width: root.value?.box.w ?? 0,
  height: root.value?.box.h ?? 0,
}))

const panelRef = ref<HTMLElement | null>(null)
const { trapTab } = useFocusTrap(panelRef)

/**
 * 处理弹窗按键事件，支持 Esc 关闭与 Tab 焦点约束。
 * @param event 键盘事件对象
 */
function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape') {
    event.stopPropagation()
    emit('close')
    return
  }
  if (event.key === 'Tab') trapTab(event)
}
</script>

<template>
  <div
    v-if="root"
    class="dt-node-modal"
    role="dialog"
    aria-modal="true"
    :aria-labelledby="hasTitle ? titleId : undefined"
    :aria-label="hasTitle ? undefined : '详情'"
    @keydown="onKeydown"
  >
    <div
      class="dt-node-modal__backdrop"
      aria-hidden="true"
      @mousedown.prevent
    />

    <div ref="panelRef" class="dt-node-modal__panel" tabindex="-1">
      <div v-if="hasTitle" class="dt-node-modal__head">
        <span :id="titleId" class="dt-node-modal__title">{{ title }}</span>
      </div>
      <button
        type="button"
        class="dt-node-modal__close"
        :class="{ 'dt-node-modal__close--bare': !hasTitle }"
        aria-label="关闭"
        @click="emit('close')"
      >
        <DtIcon name="close" :size="12" />
      </button>

      <div class="dt-node-modal__body" :style="contentStyle">
        <NodeTree
          :nodes="subtree"
          :design="contentDesign"
          :get-manifest="getManifest"
          :card-chrome="cardChrome"
          root-always-visible
        />
      </div>
    </div>
  </div>
</template>

<style scoped lang="scss">
@use '@dt/ui/mixins/dashboard-dialog' as dashboard;
.dt-node-modal {
  position: absolute;
  inset: 0;
  z-index: 9000;
  display: flex;
  align-items: center;
  justify-content: center;
}

.dt-node-modal__backdrop {
  position: absolute;
  inset: 0;
  background: color-mix(in srgb, var(--surface-base) 45%, transparent);
  backdrop-filter: blur(8px) saturate(0.85);
  animation: dt-node-modal-fade var(--motion-enter) linear both;
}

@supports not (backdrop-filter: blur(1px)) {
  .dt-node-modal__backdrop {
    background: color-mix(in srgb, var(--surface-base) 88%, transparent);
  }
}

.dt-node-modal__panel {
  position: relative;
  display: flex;
  flex-direction: column;
  max-width: 100%;
  max-height: 100%;
  @include dashboard.frame;
  animation: dt-node-modal-rise var(--motion-enter) var(--motion-ease-enter)
    both;
}

.dt-node-modal__panel:focus {
  outline: none;
}

.dt-node-modal__head {
  @include dashboard.head;
}

.dt-node-modal__title {
  overflow: hidden;
  font-size: var(--font-size-dialog);
  line-height: var(--line-height-heading);
  font-weight: 600;
  color: var(--text-title);
  text-overflow: ellipsis;
  white-space: nowrap;
}

.dt-node-modal__close {
  position: absolute;
  top: 8px;
  right: 10px;
  z-index: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  font-size: 12px;
  line-height: 1;
  color: var(--text-secondary);
  border-radius: var(--radius-sm);
  transition:
    color 0.15s ease,
    background 0.15s ease;
}

.dt-node-modal__close--bare {
  background: color-mix(in srgb, var(--surface-panel) 82%, transparent);
}

.dt-node-modal__close:hover {
  color: var(--text-title);
  background: color-mix(in srgb, var(--accent-primary) 14%, transparent);
}

.dt-node-modal__close:focus-visible {
  outline: 2px solid var(--accent-primary);
  outline-offset: 1px;
}

.dt-node-modal__body {
  position: relative;
  border-radius: 0 0 var(--radius-md) var(--radius-md);
}

@media (prefers-reduced-motion: reduce) {
  .dt-node-modal__backdrop,
  .dt-node-modal__panel {
    animation: none;
  }
}
</style>
