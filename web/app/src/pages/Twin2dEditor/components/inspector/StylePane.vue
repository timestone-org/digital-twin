<script setup lang="ts">
/**
 * @fileoverview 样式编辑侧栏面板，按当前样式焦点装配节点样式或连线样式检查器，
 * 并集成样式预览、选中图元属性与变体列表编辑能力。
 */
import type {
  Twin2dConfig,
  Twin2dEdgeStyle,
  Twin2dNodeStyle,
  Twin2dPrim,
  Twin2dVariant,
} from '@dt/twin2d'
import { DtButton, DtEmpty, DtIconButton } from '@dt/ui'
import { computed } from 'vue'

import type { Twin2dStyleFocus } from '../../scripts/editorSelection'
import type { Twin2dOrderMove } from '../../scripts/nodeOps'
import { findTwin2dPrim, updatePrim } from '../../scripts/primOps'
import {
  addVariant,
  orderVariants,
  removeVariant,
  twin2dEdgeStyleOf,
  twin2dNodeStyleOf,
  updateVariant,
} from '../../scripts/styleOps'
import type { Twin2dVariantSeed } from '../../scripts/styleOps'
import Twin2dStylePreview from '../Twin2dStylePreview.vue'
import EdgeStyleInspector from './EdgeStyleInspector.vue'
import PrimFields from './PrimFields.vue'
import StyleInspector from './StyleInspector.vue'
import VariantFields from './VariantFields.vue'

const props = withDefaults(
  defineProps<{
    /** 当前图纸配置。 */
    config: Twin2dConfig
    /** 当前编辑的样式焦点。 */
    focus: Twin2dStyleFocus
    /** 图元树中选中的图元标识，未选中时为空串。 */
    selectedPrim: string
    /** 是否展示顶部样式预览。 */
    showPreview?: boolean
  }>(),
  { showPreview: true },
)

const emit = defineEmits<{
  /** 产出一次性更新后的配置。 */
  change: [config: Twin2dConfig]
  /** 产出连续输入中的配置更新与分段标识。 */
  merge: [config: Twin2dConfig, key: string]
  /** 通知结束当前连续输入分段。 */
  endMerge: []
  /** 通知图元树选中项变更。 */
  pickPrim: [primId: string]
  /** 转发图元复制请求。 */
  copyPrim: []
  /** 转发图元粘贴请求。 */
  pastePrim: []
}>()

// 新增变体的默认条件配置
const NEW_VARIANT: Twin2dVariantSeed = {
  when: { kind: 'status', in: ['alarm'] },
}

const nodeStyle = computed<Twin2dNodeStyle | null>(() =>
  props.focus.kind === 'styles'
    ? twin2dNodeStyleOf(props.config, props.focus.id)
    : null,
)

const edgeStyle = computed<Twin2dEdgeStyle | null>(() =>
  props.focus.kind === 'edgeStyles'
    ? twin2dEdgeStyleOf(props.config, props.focus.id)
    : null,
)

/** 当前在图元树中选中的图元。 */
const prim = computed<Twin2dPrim | null>(() => {
  const style = nodeStyle.value
  if (style === null || props.selectedPrim === '') return null
  return findTwin2dPrim(style.prims, props.selectedPrim)?.prim ?? null
})

const variants = computed<readonly Twin2dVariant[]>(
  () => nodeStyle.value?.variants ?? [],
)

/**
 * 向外发送连续输入分段内的配置更新。
 * @param next 更新后的完整配置
 * @param what 参与分段标识的目标对象标识
 */
function mergeOut(next: Twin2dConfig, what: string): void {
  if (next !== props.config)
    emit('merge', next, `style:${props.focus.id}:${what}`)
}

/**
 * 更新当前选中的图元。
 * @param next 新的图元数据
 */
function onPrim(next: Twin2dPrim): void {
  const style = nodeStyle.value
  if (style === null) return
  mergeOut(updatePrim(props.config, style, next), `prim:${next.id}`)
}

/**
 * 更新指定变体配置。
 * @param next 新的变体数据
 */
function onVariant(next: Twin2dVariant): void {
  const style = nodeStyle.value
  if (style === null) return
  mergeOut(updateVariant(props.config, style, next), `variant:${next.id}`)
}

/**
 * 调整指定变体在列表中的顺序。
 * @param variantId 目标变体标识
 * @param move 排序方向
 */
function onMove(variantId: string, move: Twin2dOrderMove): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = orderVariants(props.config, style, variantId, move)
  if (next !== props.config) emit('change', next)
}

/**
 * 删除指定变体。
 * @param variantId 目标变体标识
 */
function onRemoveVariant(variantId: string): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = removeVariant(props.config, style, variantId)
  if (next !== props.config) emit('change', next)
}

/** 在变体列表末尾新增一条变体。 */
function onAddVariant(): void {
  const style = nodeStyle.value
  if (style === null) return
  const added = addVariant(props.config, style, NEW_VARIANT)
  if (added.id !== null) emit('change', added.config)
}

/** 结束当前连续输入分段。 */
function onEndMerge(): void {
  emit('endMerge')
}

/**
 * 转发子检查器的连续输入配置更新。
 * @param next 更新后的完整配置
 * @param key 连续输入分段标识
 */
function onMerge(next: Twin2dConfig, key: string): void {
  emit('merge', next, key)
}
</script>

<template>
  <div data-test="style-pane" :data-kind="focus.kind">
    <Twin2dStylePreview
      v-if="showPreview && nodeStyle !== null"
      class="mb-3"
      :node-style="nodeStyle"
    />

    <StyleInspector
      v-if="nodeStyle !== null"
      :node-style="nodeStyle"
      :config="config"
      :selected-prim="selectedPrim"
      @change="emit('change', $event)"
      @merge="onMerge"
      @end-merge="onEndMerge"
      @pick-prim="emit('pickPrim', $event)"
      @copy-prim="emit('copyPrim')"
      @paste-prim="emit('pastePrim')"
    >
      <template #prim>
        <PrimFields
          v-if="prim !== null"
          class="mt-2"
          :model-value="prim"
          :slots="nodeStyle.slots"
          data-test="style-pane-prim"
          @update:model-value="onPrim"
          @blur="onEndMerge"
        />
      </template>

      <template #variants>
        <div class="flex flex-col gap-2" data-test="style-pane-variants">
          <VariantFields
            v-for="(variant, seat) in variants"
            :key="variant.id"
            :model-value="variant"
            :prims="nodeStyle.prims"
            :slots="nodeStyle.slots"
            :order="seat"
            :total="variants.length"
            class="rounded border border-border-subtle p-2"
            :data-test="`style-pane-variant-${variant.id}`"
            @update:model-value="onVariant"
            @move="onMove(variant.id, $event)"
            @blur="onEndMerge"
          />
          <div class="flex items-center gap-1">
            <DtIconButton
              size="sm"
              variant="outline"
              intent="primary"
              data-test="style-pane-add-variant"
              icon="plus"
              label="加一条变体"
              @click="onAddVariant"
            />
            <DtButton
              v-for="variant in variants"
              :key="variant.id"
              size="xs"
              variant="ghost"
              intent="danger"
              icon="trash"
              :aria-label="`删除变体 ${variant.id}`"
              :title="`删除变体 ${variant.id}`"
              :data-test="`style-pane-drop-${variant.id}`"
              @click="onRemoveVariant(variant.id)"
            />
          </div>
        </div>
      </template>
    </StyleInspector>

    <EdgeStyleInspector
      v-else-if="edgeStyle !== null"
      :edge-style="edgeStyle"
      :config="config"
      @change="emit('change', $event)"
      @merge="onMerge"
      @end-merge="onEndMerge"
    />

    <DtEmpty
      v-else
      size="inline"
      icon="palette"
      title="未找到指定样式"
      hint="该样式可能已被删除或未随图形导入。请检查样式库。"
      data-test="style-pane-empty"
    />
  </div>
</template>
