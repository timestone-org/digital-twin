<script setup lang="ts">
/**
 * @fileoverview 大屏节点树层渲染器，按层级坐标与可见性渲染当前层模块节点，并递归渲染容器子节点。
 */
import type { CardChrome } from '@dt/contracts'
import { resolveContentInset } from '@dt/modules'
import { computed, inject, type CSSProperties } from 'vue'

import { INTERACTION_KEY } from './interactionRuntime'
import ModuleRenderer from './ModuleRenderer.vue'
import {
  containerGeometry,
  moduleRect,
  type DesignSize,
} from './dashboardGeometry'
import { ENTER_STAGGER_MS, entranceDelays } from './entranceStagger'
import type { GetModuleManifest, RuntimeNode } from './nodeTree'

defineOptions({ name: 'NodeTree' })

const props = defineProps<{
  /** 当前层待渲染的节点列表。 */
  nodes: readonly RuntimeNode[]
  /** 当前层坐标系尺寸。 */
  design: DesignSize
  /** 按模块类型获取模块清单的解析器。 */
  getManifest: GetModuleManifest
  /** 大屏级默认卡片外观。 */
  cardChrome?: CardChrome | undefined
  /** 当前递归层级深度。 */
  depth?: number
  /** 当前层入场延迟基准毫秒数。 */
  enterBaseMs?: number
  /** 是否忽略本层节点初始可见性并全部渲染。 */
  rootAlwaysVisible?: boolean
}>()

const MAX_DEPTH = 24 // 节点树最大递归深度

const currentDepth = computed(() => props.depth ?? 0)

const canRecurse = computed(() => currentDepth.value < MAX_DEPTH)

const interaction = inject(INTERACTION_KEY, null)

const visibleNodes = computed(() =>
  props.nodes.filter((node) => {
    if (props.rootAlwaysVisible === true) return true
    return interaction === null
      ? node.isVisible
      : interaction.isVisible(node.id)
  }),
)

const layerStyle = computed<CSSProperties>(() => ({
  width: `${props.design.width}px`,
  height: `${props.design.height}px`,
}))

const enterDelays = computed(() =>
  entranceDelays(visibleNodes.value, props.enterBaseMs ?? 0),
)

/**
 * 获取指定节点的入场延迟毫秒数。
 * @param node 目标节点
 */
function enterDelayOf(node: RuntimeNode): number {
  return enterDelays.value.get(node.id) ?? 0
}

/**
 * 计算节点在当前层中的位置尺寸与入场延迟样式。
 * @param node 目标节点
 */
function styleOf(node: RuntimeNode): CSSProperties {
  const rect = moduleRect(node.box)
  return {
    left: `${rect.left}px`,
    top: `${rect.top}px`,
    width: `${rect.width}px`,
    height: `${rect.height}px`,
    zIndex: node.zIndex,
    '--dt-node-enter-delay': `${enterDelayOf(node)}ms`,
  }
}

/**
 * 计算容器节点子层的坐标系尺寸。
 * @param node 容器节点
 */
function childDesignOf(node: RuntimeNode): DesignSize {
  return containerGeometry(
    moduleRect(node.box),
    resolveContentInset(node.config, props.getManifest(node.moduleType)),
  )
}
</script>

<template>
  <div class="dt-node-layer" :style="layerStyle">
    <div
      v-for="node in visibleNodes"
      :key="node.id"
      class="dt-node"
      :data-dashboard-node-id="node.id"
      :style="styleOf(node)"
    >
      <ModuleRenderer
        :module-type="node.moduleType"
        :config="node.config"
        :bindings="node.bindings"
        :node-id="node.id"
        :get-manifest="getManifest"
        :card-chrome="cardChrome"
      >
        <NodeTree
          v-if="node.isContainer && canRecurse"
          :nodes="node.children"
          :design="childDesignOf(node)"
          :get-manifest="getManifest"
          :card-chrome="cardChrome"
          :depth="currentDepth + 1"
          :enter-base-ms="enterDelayOf(node) + ENTER_STAGGER_MS"
        />
      </ModuleRenderer>
    </div>
  </div>
</template>

<style scoped lang="scss">
.dt-node-layer {
  position: relative;
  overflow: hidden;
}

.dt-node {
  position: absolute;
  animation: dt-node-enter 0.5s cubic-bezier(0.22, 0.61, 0.36, 1) both;
  animation-delay: var(--dt-node-enter-delay, 0ms);
}

@media (prefers-reduced-motion: reduce) {
  .dt-node {
    animation: none;
  }
}
</style>
