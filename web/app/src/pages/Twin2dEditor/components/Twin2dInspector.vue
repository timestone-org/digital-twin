<script setup lang="ts">
/**
 * @fileoverview 右栏检查器分发容器，根据当前选中对象或聚焦样式渲染对应检查器。
 */
import type {
  Twin2dConfig,
  Twin2dEdge,
  Twin2dMark,
  Twin2dNode,
} from '@dt/twin2d'
import { computed } from 'vue'

import type { Twin2dStyleFocus } from '../scripts/editorSelection'
import type { Twin2dSelection } from '../scripts/types'
import CanvasInspector from './inspector/CanvasInspector.vue'
import EdgeInspector from './inspector/EdgeInspector.vue'
import MarkInspector from './inspector/MarkInspector.vue'
import NodeInspector from './inspector/NodeInspector.vue'
import StylePane from './inspector/StylePane.vue'

/** 当前检查器对应的编辑目标。 */
type InspectorTarget =
  | { kind: 'canvas' }
  | { kind: 'node'; node: Twin2dNode }
  | { kind: 'edge'; edge: Twin2dEdge }
  | { kind: 'mark'; mark: Twin2dMark }

const props = withDefaults(
  defineProps<{
    /** 整份配置；检查器改完整份产出往上抛。 */
    config: Twin2dConfig
    /** 当前选中，来自 `editorSelection` 的 `inspect` 派生。 */
    selection: Twin2dSelection
    /** 正在编辑的样式；非空时这一栏归它。 */
    styleFocus?: Twin2dStyleFocus | null
    /** 图元树上选中的那一枚；空串 = 一枚都没选。 */
    selectedPrim?: string
  }>(),
  { styleFocus: null, selectedPrim: '' },
)

const emit = defineEmits<{
  /** 一次性改动，落一帧撤销。 */
  change: [config: Twin2dConfig]
  /** 连续输入：同 `key` 的连着并成一帧。 */
  merge: [config: Twin2dConfig, key: string]
  /** 焦点离开输入框，这一段连续输入到此为止。 */
  endMerge: []
  /** 图元树上选中了一枚；空串 = 取消选中。画布怎么高亮由装配层接。 */
  pickPrim: [primId: string]
  /** 图元树上按了复制；剪贴板归页面持有（与 ⌘C 同一支），本层只转发。 */
  copyPrim: []
  /** 图元树上按了粘贴；同上。 */
  pastePrim: []
  /** 从节点检查器一键进入样式工作台。 */
  editStyle: [styleId: string]
  /** 从连线检查器一键进入连线样式工作台。 */
  editEdgeStyle: [styleId: string]
}>()

// 默认回退的画布检查器目标
const CANVAS_TARGET: InspectorTarget = { kind: 'canvas' }

/**
 * 解析当前选中项对应的检查器目标。
 * @param config 整份配置
 * @param at 当前选中
 */
function targetOf(config: Twin2dConfig, at: Twin2dSelection): InspectorTarget {
  switch (at.kind) {
    case 'nodes': {
      const node = config.nodes.find((row) => row.id === at.id)
      return node === undefined ? CANVAS_TARGET : { kind: 'node', node }
    }
    case 'edges': {
      const edge = config.edges.find((row) => row.id === at.id)
      return edge === undefined ? CANVAS_TARGET : { kind: 'edge', edge }
    }
    case 'marks': {
      const mark = config.marks.find((row) => row.id === at.id)
      return mark === undefined ? CANVAS_TARGET : { kind: 'mark', mark }
    }
    default:
      return CANVAS_TARGET
  }
}

const target = computed<InspectorTarget>(() =>
  targetOf(props.config, props.selection),
)

const styleFocus = computed<Twin2dStyleFocus | null>(
  () => props.styleFocus ?? null,
)
const selectedPrim = computed(() => props.selectedPrim ?? '')

/** 当前展示的检查器类别。 */
const kind = computed(() =>
  styleFocus.value === null ? target.value.kind : 'style',
)

const node = computed<Twin2dNode | null>(() =>
  target.value.kind === 'node' ? target.value.node : null,
)
const edge = computed<Twin2dEdge | null>(() =>
  target.value.kind === 'edge' ? target.value.edge : null,
)
const mark = computed<Twin2dMark | null>(() =>
  target.value.kind === 'mark' ? target.value.mark : null,
)

/**
 * 一次性改动往上抛。
 * @param next 整份新配置
 */
function onChange(next: Twin2dConfig): void {
  emit('change', next)
}

/**
 * 连续输入的一帧往上抛。
 * @param next 整份新配置
 * @param key 这一段连续输入的标识
 */
function onMerge(next: Twin2dConfig, key: string): void {
  emit('merge', next, key)
}

/**
 * 结束当前连续输入合并段。
 */
function onEndMerge(): void {
  emit('endMerge')
}

/**
 * 图元树上选中了一枚。
 * @param primId 那一枚的 id；空串 = 取消选中
 */
function onPickPrim(primId: string): void {
  emit('pickPrim', primId)
}
</script>

<template>
  <div class="twin-inspector" :data-kind="kind" data-test="twin2d-inspector">
    <StylePane
      v-if="styleFocus !== null"
      :config="config"
      :focus="styleFocus"
      :selected-prim="selectedPrim"
      @change="onChange"
      @merge="onMerge"
      @end-merge="onEndMerge"
      @pick-prim="onPickPrim"
      @copy-prim="emit('copyPrim')"
      @paste-prim="emit('pastePrim')"
    />
    <NodeInspector
      v-else-if="node !== null"
      :key="node.id"
      :node="node"
      :config="config"
      @change="onChange"
      @merge="onMerge"
      @end-merge="onEndMerge"
      @edit-style="emit('editStyle', $event)"
    />
    <EdgeInspector
      v-else-if="edge !== null"
      :key="edge.id"
      :edge="edge"
      :config="config"
      @change="onChange"
      @merge="onMerge"
      @end-merge="onEndMerge"
      @edit-edge-style="emit('editEdgeStyle', $event)"
    />
    <MarkInspector
      v-else-if="mark !== null"
      :key="mark.id"
      :mark="mark"
      :config="config"
      @change="onChange"
      @merge="onMerge"
      @end-merge="onEndMerge"
    />
    <CanvasInspector
      v-else
      :config="config"
      @change="onChange"
      @merge="onMerge"
      @end-merge="onEndMerge"
    />
  </div>
</template>

<style scoped lang="scss">
@use '@/styles/twin-inspector-grids' as grids;

.twin-inspector {
  @include grids.fields;
}
</style>
