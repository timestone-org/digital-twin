<script setup lang="ts">
/** @fileoverview 页内节点样式工作台，提供图元、引脚、槽位与变体的可视化编辑与快捷键交互。 */
import type {
  Pt,
  Twin2dConfig,
  Twin2dNodeStyle,
  Twin2dPrimKind,
  Twin2dVariant,
} from '@dt/twin2d'
import { DtButton, DtEmpty, DtResizableLayout } from '@dt/ui'
import { computed, ref, watch } from 'vue'

import type { Twin2dOrderMove } from '../scripts/nodeOps'
import {
  addPrim,
  findTwin2dPrim,
  orderPrims,
  removePrim,
  updatePrim,
} from '../scripts/primOps'
import { twin2dPrimAddAt } from '../scripts/primTreeRows'
import type { Twin2dPointSeq } from '../scripts/shapeText'
import { useTwin2dShortcuts } from '../scripts/shortcuts'
import {
  addPort,
  addSlot,
  addVariant,
  orderVariants,
  removePort,
  removeSlot,
  removeVariant,
  restoreBuiltinNodeStyle,
  twin2dNodeStyleOf,
  twin2dNodeStyleOrigin,
  twin2dNodeStyleUsage,
  updateNodeStyle,
  updateVariant,
  writeNodeStyle,
} from '../scripts/styleOps'
import type { Twin2dVariantSeed } from '../scripts/styleOps'
import {
  TWIN_2D_STYLE_STUDIO_PANES,
  nudgePrimBy,
  studioPrimSeed,
} from '../scripts/styleStudioOps'
import type {
  Twin2dLocalRect,
  Twin2dStudioTarget,
  Twin2dStudioTool,
} from '../scripts/styleStudioOps'
import { useStyleStudioHotkeys } from '../scripts/styleStudioShortcuts'
import {
  STUDIO_VARIANT_PRESETS,
  diffPrimToPatch,
  diffPrimsToVariant,
  effectivePrimForVariant,
  patchedPrimIds,
  previewForVariant,
  recordingCanvasStyle,
  variantDisplayLabel,
  withVariantPrimPatch,
} from '../scripts/styleStudioVariants'
import { nodeLocalToVecPoint } from '../scripts/styleStudioVecPick'
import StyleStudioCanvas from './StyleStudioCanvas.vue'
import StyleStudioHeader from './StyleStudioHeader.vue'
import StyleStudioInspector from './StyleStudioInspector.vue'
import StyleStudioLeftRail from './StyleStudioLeftRail.vue'
import StyleStudioShortcutHelp from './StyleStudioShortcutHelp.vue'
import StyleStudioVariantBar from './StyleStudioVariantBar.vue'

// 默认新建变体的触发条件
const NEW_VARIANT: Twin2dVariantSeed = {
  when: { kind: 'status', in: ['alarm'] },
}

const props = defineProps<{
  config: Twin2dConfig
  styleId: string
  selectedPrim: string
}>()

const emit = defineEmits<{
  close: []
  change: [config: Twin2dConfig]
  merge: [config: Twin2dConfig, key: string]
  endMerge: []
  pickPrim: [primId: string]
  copyPrim: []
  pastePrim: []
  undo: []
  redo: []
  save: []
}>()

/** 样式工作台画布暴露的视图与几何查询句柄。 */
interface StudioCanvasHandle {
  zoomIn: () => void
  zoomOut: () => void
  resetView: () => void
  selectedPrimRect: () => Twin2dLocalRect | null
}

const leftRail = ref<InstanceType<typeof StyleStudioLeftRail> | null>(null)
const studioCanvas = ref<StudioCanvasHandle | null>(null)
const target = ref<Twin2dStudioTarget>({ kind: 'root' })
const tool = ref<Twin2dStudioTool>('select')
const showOutline = ref(true)
const showGrid = ref(true)
const checkerboard = ref(false)
const showShortcuts = ref(false)
const recordingVariantId = ref('')
const pickedPoints = ref<Twin2dPointSeq | null>(null)
const pickingTarget = ref<'poly' | 'path' | null>(null)

const nodeStyle = computed<Twin2dNodeStyle | null>(() =>
  twin2dNodeStyleOf(props.config, props.styleId),
)
const recordingVariant = computed<Twin2dVariant | null>(() => {
  const style = nodeStyle.value
  if (style === null || recordingVariantId.value === '') return null
  return (
    style.variants.find((item) => item.id === recordingVariantId.value) ?? null
  )
})
const canvasNodeStyle = computed<Twin2dNodeStyle | null>(() => {
  const style = nodeStyle.value
  if (style === null) return null
  return recordingVariant.value === null
    ? style
    : recordingCanvasStyle(style, recordingVariant.value)
})
const recordingPreview = computed(() =>
  recordingVariant.value === null
    ? null
    : previewForVariant(recordingVariant.value),
)
const recordingLabel = computed(() =>
  recordingVariant.value === null
    ? ''
    : variantDisplayLabel(recordingVariant.value),
)
const patchedPrims = computed(() => patchedPrimIds(recordingVariant.value))
const origin = computed(() =>
  twin2dNodeStyleOrigin(props.config, props.styleId),
)
const usedBy = computed(
  () => twin2dNodeStyleUsage(props.config, props.styleId).length,
)
const selectedPort = computed(() =>
  target.value.kind === 'port' ? target.value.id : '',
)

watch(
  () => props.selectedPrim,
  (id) => {
    endVecPick()
    if (id !== '') target.value = { kind: 'prim', id }
    else if (target.value.kind === 'prim') target.value = { kind: 'root' }
  },
  { immediate: true },
)

watch(
  () => props.styleId,
  () => {
    endVecPick()
    target.value = { kind: 'root' }
    tool.value = 'select'
    recordingVariantId.value = ''
  },
)

watch(nodeStyle, (style) => {
  if (style === null) return
  if (
    recordingVariantId.value !== '' &&
    !style.variants.some((item) => item.id === recordingVariantId.value)
  ) {
    recordingVariantId.value = ''
  }
  const cur = target.value
  if (cur.kind === 'prim' && findTwin2dPrim(style.prims, cur.id) === null) {
    target.value = { kind: 'root' }
    emit('pickPrim', '')
  } else if (
    cur.kind === 'port' &&
    !style.ports.some((item) => item.id === cur.id)
  ) {
    target.value = { kind: 'root' }
  } else if (
    cur.kind === 'slot' &&
    !style.slots.some((item) => item.key === cur.key)
  ) {
    target.value = { kind: 'root' }
  } else if (
    cur.kind === 'variant' &&
    !style.variants.some((item) => item.id === cur.id)
  ) {
    target.value = { kind: 'root' }
  }
})

/** 切换工作台当前编辑目标。 @param next 新目标 */
function pickTarget(next: Twin2dStudioTarget): void {
  endVecPick()
  target.value = next
  emit('pickPrim', next.kind === 'prim' ? next.id : '')
}
/** 选中指定图元。 @param primId 图元 id */
function onPickPrim(primId: string): void {
  endVecPick()
  emit('pickPrim', primId)
  target.value = primId === '' ? { kind: 'root' } : { kind: 'prim', id: primId }
}
/** 选中指定引脚。 @param portId 引脚 id */
function onPickPort(portId: string): void {
  endVecPick()
  emit('pickPrim', '')
  target.value = { kind: 'port', id: portId }
}
/** 选中样式根节点。 */
function onSelectRoot(): void {
  endVecPick()
  emit('pickPrim', '')
  target.value = { kind: 'root' }
}
/** 切换当前录制的变体。 @param variantId 变体 id */
function onRecordVariant(variantId: string): void {
  recordingVariantId.value = variantId
  if (variantId !== '' && target.value.kind === 'variant') {
    target.value = { kind: 'root' }
  }
}
/** 按预设新建变体并进入录制。 @param presetKey 预设标识 */
function onAddVariantPreset(presetKey: string): void {
  const style = nodeStyle.value
  if (style === null) return
  const preset = STUDIO_VARIANT_PRESETS.find((item) => item.key === presetKey)
  const added = addVariant(props.config, style, preset?.seed ?? NEW_VARIANT)
  if (added.id === null) return
  emit('change', added.config)
  recordingVariantId.value = added.id
  emit('pickPrim', '')
  target.value = { kind: 'root' }
}

/** 提交样式或录制变体的改动。 @param style 新样式 */
function onCommitStyle(style: Twin2dNodeStyle): void {
  const base = nodeStyle.value
  const rec = recordingVariant.value
  if (base === null || rec === null) {
    emit('change', writeNodeStyle(props.config, style))
    return
  }
  let nextConfig = props.config
  let activeStyle = base
  if (style.size !== base.size || style.ports !== base.ports) {
    nextConfig = updateNodeStyle(nextConfig, activeStyle, {
      size: style.size,
      ports: style.ports,
    })
    activeStyle = twin2dNodeStyleOf(nextConfig, activeStyle.id) ?? activeStyle
  }
  const nextVariant = diffPrimsToVariant(base.prims, style.prims, rec)
  if (nextVariant !== rec) {
    nextConfig = updateVariant(nextConfig, activeStyle, nextVariant)
  }
  if (nextConfig !== props.config) emit('change', nextConfig)
}

/** 恢复内置节点样式。 */
function onRestore(): void {
  const next = restoreBuiltinNodeStyle(props.config, props.styleId)
  if (next !== props.config) emit('change', next)
}

/** 新增图元并选中。 @param kind 图元类型 */
function onAddPrim(kind: Twin2dPrimKind): void {
  const style = nodeStyle.value
  if (style === null) return
  const spotInfo = twin2dPrimAddAt(style.prims, props.selectedPrim)
  const parent =
    spotInfo.spot.parentId === null
      ? null
      : (findTwin2dPrim(style.prims, spotInfo.spot.parentId)?.prim ?? null)
  const inFlowBox =
    parent !== null && parent.kind === 'box' && parent.layout.flow !== 'none'
  const added = addPrim(
    props.config,
    style,
    spotInfo.spot,
    studioPrimSeed(kind, style.size, inFlowBox),
  )
  if (added.id === null) return
  emit('change', added.config)
  onPickPrim(added.id)
  leftRail.value?.setTab('layers')
}

/** 调整图元层级顺序。 @param primId 图元 id @param move 移动方向 */
function onOrderPrim(primId: string, move: Twin2dOrderMove): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = orderPrims(props.config, style, primId, move)
  if (next !== props.config) emit('change', next)
}
/** 删除指定图元。 @param primId 图元 id */
function onRemovePrim(primId: string): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = removePrim(props.config, style, primId)
  if (next === props.config) return
  emit('change', next)
  onSelectRoot()
}
/** 新增引脚并选中。 */
function onAddPort(): void {
  const style = nodeStyle.value
  if (style === null) return
  const added = addPort(props.config, style, {
    at: { kind: 'perim', t: 0.375 },
    side: 'right',
  })
  if (added.id === null) return
  emit('change', added.config)
  onPickPort(added.id)
}
/** 删除指定引脚。 @param portId 引脚 id */
function onRemovePort(portId: string): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = removePort(props.config, style, portId)
  if (next !== props.config) emit('change', next)
}
/** 新增读数槽位并选中。 */
function onAddSlot(): void {
  const style = nodeStyle.value
  if (style === null) return
  const added = addSlot(props.config, style, { label: '新读数' })
  if (added.id === null) return
  emit('change', added.config)
  pickTarget({ kind: 'slot', key: added.id })
}
/** 删除指定槽位。 @param slotKey 槽位键 */
function onRemoveSlot(slotKey: string): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = removeSlot(props.config, style, slotKey)
  if (next !== props.config) emit('change', next)
}
/** 新增默认变体并选中。 */
function onAddVariant(): void {
  const style = nodeStyle.value
  if (style === null) return
  const added = addVariant(props.config, style, NEW_VARIANT)
  if (added.id === null) return
  emit('change', added.config)
  pickTarget({ kind: 'variant', id: added.id })
}
/** 删除指定变体。 @param variantId 变体 id */
function onRemoveVariant(variantId: string): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = removeVariant(props.config, style, variantId)
  if (next !== props.config) emit('change', next)
}
/** 调整变体顺序。 @param variantId 变体 id @param move 移动方向 */
function onMoveVariant(variantId: string, move: Twin2dOrderMove): void {
  const style = nodeStyle.value
  if (style === null) return
  const next = orderVariants(props.config, style, variantId, move)
  if (next !== props.config) emit('change', next)
}

/** 按增量微调当前选中图元。 @param delta 偏移 @param repeat 是否连发 */
function onStudioNudge(delta: Pt, repeat: boolean): void {
  const style = nodeStyle.value
  if (style === null || target.value.kind !== 'prim') return
  const found = findTwin2dPrim(style.prims, target.value.id)
  if (found === null) return
  const rec = recordingVariant.value
  if (rec !== null) {
    const current = effectivePrimForVariant(
      found.prim,
      rec.patch[found.prim.id],
    )
    const moved = nudgePrimBy(current, style.size, delta)
    if (moved === current) return
    const nextVariant = withVariantPrimPatch(
      rec,
      found.prim.id,
      diffPrimToPatch(found.prim, moved),
    )
    if (!repeat) emit('endMerge')
    emit(
      'merge',
      updateVariant(props.config, style, nextVariant),
      `studio:rec-nudge:${style.id}:${rec.id}:${found.prim.id}`,
    )
    return
  }
  const moved = nudgePrimBy(found.prim, style.size, delta)
  if (moved === found.prim) return
  if (!repeat) emit('endMerge')
  emit(
    'merge',
    updatePrim(props.config, style, moved),
    `studio:nudge:${style.id}:${moved.id}`,
  )
}

/** 删除当前选中的图元或引脚。 */
function onStudioRemove(): void {
  if (recordingVariant.value !== null) return
  if (target.value.kind === 'prim') onRemovePrim(target.value.id)
  else if (target.value.kind === 'port') onRemovePort(target.value.id)
}

/** 开始矢量点拾取模式。 @param kind 拾取图形类别 */
function startVecPick(kind: 'poly' | 'path'): void {
  pickingTarget.value = kind
  pickedPoints.value = []
  tool.value = 'pick-vec'
}
/** 结束矢量点拾取模式。 */
function endVecPick(): void {
  if (pickingTarget.value === null && pickedPoints.value === null) return
  pickingTarget.value = null
  pickedPoints.value = null
  if (tool.value === 'pick-vec') tool.value = 'select'
}
/** 记录画布上拾取的矢量点。 @param local 局部坐标 @param snap 是否吸附 */
function onPickVecPoint(local: Pt, snap: boolean): void {
  const style = canvasNodeStyle.value
  const current = pickedPoints.value
  if (style === null || current === null || target.value.kind !== 'prim') return
  const found = findTwin2dPrim(style.prims, target.value.id)
  if (found === null || found.prim.kind !== 'vec') return
  const rect = studioCanvas.value?.selectedPrimRect() ?? {
    x: 0,
    y: 0,
    w: style.size.w,
    h: style.size.h,
  }
  const pt = nodeLocalToVecPoint(local, found.prim.coord, rect, snap)
  pickedPoints.value = [...current, pt]
}
/** 撤销最后一个已拾取矢量点。 */
function onUndoVecPoint(): void {
  const current = pickedPoints.value
  if (current !== null && current.length > 0) {
    pickedPoints.value = current.slice(0, -1)
  }
}
/** 切换当前选中图元的显隐状态。 */
function toggleSelectedPrimHidden(): void {
  const style = nodeStyle.value
  if (style === null || target.value.kind !== 'prim') return
  const found = findTwin2dPrim(style.prims, target.value.id)
  if (found === null) return
  const rec = recordingVariant.value
  if (rec !== null) {
    const cur = effectivePrimForVariant(found.prim, rec.patch[found.prim.id])
    const toggled = { ...cur, hidden: !cur.hidden }
    const nextVariant = withVariantPrimPatch(
      rec,
      found.prim.id,
      diffPrimToPatch(found.prim, toggled),
    )
    emit('change', updateVariant(props.config, style, nextVariant))
    return
  }
  emit(
    'change',
    updatePrim(props.config, style, {
      ...found.prim,
      hidden: !found.prim.hidden,
    }),
  )
}

/** 响应工作台内 Escape 按键退出当前层级。 */
function onStudioEscape(): void {
  if (showShortcuts.value) showShortcuts.value = false
  else if (tool.value === 'pick-vec') endVecPick()
  else if (tool.value !== 'select') tool.value = 'select'
  else if (target.value.kind !== 'root') onSelectRoot()
  else if (recordingVariantId.value !== '') recordingVariantId.value = ''
}

useTwin2dShortcuts({
  grid: () => 1,
  suspended: () => showShortcuts.value,
  handlers: {
    save: () => emit('save'),
    undo: () => emit('undo'),
    redo: () => emit('redo'),
    copy: () => emit('copyPrim'),
    cut: () => {
      if (recordingVariant.value !== null || target.value.kind !== 'prim') {
        return
      }
      emit('copyPrim')
      onRemovePrim(target.value.id)
    },
    paste: () => emit('pastePrim'),
    duplicate: () => {
      if (target.value.kind !== 'prim') return
      emit('copyPrim')
      emit('pastePrim')
    },
    remove: onStudioRemove,
    selectAll: () => undefined,
    escape: onStudioEscape,
    nudge: onStudioNudge,
  },
})

useStyleStudioHotkeys({
  suspended: () => showShortcuts.value,
  onZoomIn: () => studioCanvas.value?.zoomIn(),
  onZoomOut: () => studioCanvas.value?.zoomOut(),
  onZoomReset: () => studioCanvas.value?.resetView(),
  onLayerBackward: () => {
    if (recordingVariant.value === null && target.value.kind === 'prim') {
      onOrderPrim(target.value.id, 'backward')
    }
  },
  onLayerForward: () => {
    if (recordingVariant.value === null && target.value.kind === 'prim') {
      onOrderPrim(target.value.id, 'forward')
    }
  },
  onToggleHidden: toggleSelectedPrimHidden,
  onToggleGrid: () => {
    showGrid.value = !showGrid.value
  },
  onToggleOutline: () => {
    showOutline.value = !showOutline.value
  },
  onToggleAddPort: () => {
    if (tool.value === 'pick-vec') endVecPick()
    tool.value = tool.value === 'add-port' ? 'select' : 'add-port'
  },
  onSelectTool: () => {
    if (tool.value === 'pick-vec') endVecPick()
    tool.value = 'select'
  },
  onFinishPick: () => {
    if (tool.value !== 'pick-vec') return false
    endVecPick()
    return true
  },
  onToggleHelp: () => {
    showShortcuts.value = !showShortcuts.value
  },
})
</script>

<template>
  <div
    class="flex h-full min-h-0 flex-1 flex-col gap-2"
    data-test="style-studio"
    :data-style-id="styleId"
  >
    <StyleStudioHeader
      :node-style="nodeStyle"
      :origin="origin"
      :used-by="usedBy"
      :show-outline="showOutline"
      :show-grid="showGrid"
      :checkerboard="checkerboard"
      @close="emit('close')"
      @restore="onRestore"
      @toggle-outline="showOutline = !showOutline"
      @toggle-grid="showGrid = !showGrid"
      @toggle-checker="checkerboard = !checkerboard"
      @open-help="showShortcuts = true"
    />

    <StyleStudioVariantBar
      v-if="nodeStyle !== null"
      :variants="nodeStyle.variants"
      :recording-id="recordingVariant?.id ?? ''"
      @record="onRecordVariant"
      @add-preset="onAddVariantPreset"
    />

    <DtEmpty
      v-if="nodeStyle === null || canvasNodeStyle === null"
      class="flex-1"
      icon="palette"
      title="未找到指定样式"
      hint="该样式可能已被删除，请返回画布重新选择。"
      data-test="style-studio-empty"
    >
      <DtButton variant="outline" intent="neutral" @click="emit('close')">
        返回 2D 画布
      </DtButton>
    </DtEmpty>

    <DtResizableLayout
      v-else
      class="min-h-0 flex-1 overflow-hidden rounded border border-border-subtle"
      storage-key="dt.twin2d-editor.style-studio"
      :stack-at="780"
      :panes="TWIN_2D_STYLE_STUDIO_PANES"
    >
      <template #structure>
        <StyleStudioLeftRail
          ref="leftRail"
          :config="config"
          :node-style="nodeStyle"
          :target="target"
          :selected-prim="selectedPrim"
          :recording-variant-id="recordingVariant?.id ?? ''"
          :patched-prims="patchedPrims"
          @change="emit('change', $event)"
          @pick-target="pickTarget"
          @pick-prim="onPickPrim"
          @copy-prim="emit('copyPrim')"
          @paste-prim="emit('pastePrim')"
          @add-port="onAddPort"
          @start-add-port-tool="tool = 'add-port'"
          @remove-port="onRemovePort"
          @add-slot="onAddSlot"
          @remove-slot="onRemoveSlot"
          @add-variant="onAddVariant"
          @remove-variant="onRemoveVariant"
          @move-variant="onMoveVariant"
          @record-variant="onRecordVariant"
        />
      </template>

      <template #canvas>
        <StyleStudioCanvas
          ref="studioCanvas"
          :node-style="canvasNodeStyle"
          :selected-prim="selectedPrim"
          :selected-port="selectedPort"
          :show-outline="showOutline"
          :show-grid="showGrid"
          :checkerboard="checkerboard"
          :tool="tool"
          :recording-label="recordingLabel"
          :recording-preview="recordingPreview"
          :picked-points="pickedPoints"
          :picking-target="pickingTarget"
          @select-root="onSelectRoot"
          @pick-prim="onPickPrim"
          @pick-port="onPickPort"
          @commit-style="onCommitStyle"
          @order-prim="onOrderPrim"
          @add-prim="onAddPrim"
          @set-tool="tool = $event"
          @pick-vec-point="onPickVecPoint"
          @undo-vec-point="onUndoVecPoint"
          @end-vec-pick="endVecPick"
        />
      </template>

      <template #inspector>
        <StyleStudioInspector
          :config="config"
          :node-style="nodeStyle"
          :target="target"
          :recording-variant="recordingVariant"
          :picked-points="pickedPoints"
          can-pick-vec
          @change="emit('change', $event)"
          @merge="(next, key) => emit('merge', next, key)"
          @end-merge="emit('endMerge')"
          @select-root="onSelectRoot"
          @pick-prim="onPickPrim"
          @select-port="onPickPort"
          @select-slot="pickTarget({ kind: 'slot', key: $event })"
          @copy-prim="emit('copyPrim')"
          @remove-prim="onRemovePrim"
          @remove-variant="onRemoveVariant"
          @move-variant="onMoveVariant"
          @exit-recording="onRecordVariant('')"
          @start-vec-pick="startVecPick"
          @end-vec-pick="endVecPick"
        />
      </template>
    </DtResizableLayout>

    <StyleStudioShortcutHelp v-model:open="showShortcuts" mode="node" />
  </div>
</template>
