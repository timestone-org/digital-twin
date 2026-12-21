<script setup lang="ts">
/**
 * @fileoverview 样式图元树面板，展示图元层级并支持选中、拖拽重排、新增、
 * 复制、显隐切换、剪贴板操作及删除图元。
 */
import { TWIN_2D_PRIM_KINDS } from '@dt/twin2d'
import type { Twin2dConfig, Twin2dNodeStyle, Twin2dPrimKind } from '@dt/twin2d'
import { DtButton, DtEmpty, DtIcon, DtNotice, DtIconButton } from '@dt/ui'
import { computed, ref } from 'vue'

import type { Twin2dOrderMove } from '../../scripts/nodeOps'
import {
  TWIN_2D_PRIM_MOVE_BLOCK_LABELS,
  addPrim,
  duplicatePrim,
  findTwin2dPrim,
  movePrim,
  orderPrims,
  removePrim,
  twin2dPrimMoveBlock,
  twin2dPrimSpotBlock,
  updatePrim,
} from '../../scripts/primOps'
import type { Twin2dPrimSpot } from '../../scripts/primOps'
import {
  TWIN_2D_PRIM_KIND_LABELS,
  TWIN_2D_PRIM_SEEDS,
  twin2dPrimAddAt,
  twin2dPrimRows,
} from '../../scripts/primTreeRows'
import type { Twin2dPrimRow } from '../../scripts/primTreeRows'

const props = defineProps<{
  /** 当前图纸配置。 */
  config: Twin2dConfig
  /** 当前编辑的节点样式。 */
  nodeStyle: Twin2dNodeStyle
  /** 当前选中的图元标识，未选中时为空串。 */
  selected: string
  /** 当前录制变体已覆盖的图元标识集合。 */
  patchedPrims?: ReadonlySet<string>
  /** 当前编辑会话中已锁定（点击透传）的图元标识集合。 */
  lockedPrims?: ReadonlySet<string>
}>()

const emit = defineEmits<{
  /** 产出变更后的完整配置。 */
  change: [config: Twin2dConfig]
  /** 通知选中的图元标识变更，空串表示取消选中。 */
  pick: [primId: string]
  /** 请求将选中图元及其子树复制到剪贴板。 */
  copy: []
  /** 请求从剪贴板粘贴图元到当前图元树。 */
  paste: []
  /** 切换指定图元的会话级锁定透传状态。 */
  toggleLock: [primId: string]
}>()

// 图元拖拽载荷 MIME 类型
const PRIM_DRAG_MIME = 'application/x-twin2d-prim-id'

// 图元树每层缩进像素数
const INDENT_PX = 12

/** 图元行尾操作按钮定义。 */
interface Twin2dRowAction {
  /** 操作标识。 */
  key: string
  /** 操作名称。 */
  label: string
  icon: string
  danger: boolean
  run: (primId: string) => void
}

/** 当前正在拖拽的图元标识。 */
const dragging = ref('')

/** 当前悬停的放置目标标识。 */
const hovering = ref('')

/** 当前拖拽或新增操作被阻止时的提示文本。 */
const blocked = ref('')

const rows = computed<readonly Twin2dPrimRow[]>(() =>
  twin2dPrimRows(props.nodeStyle.prims),
)

const addAt = computed(() =>
  twin2dPrimAddAt(props.nodeStyle.prims, props.selected),
)

/** 当前新增目标位置不可用时的提示文本。 */
const addBlocked = computed(
  () =>
    TWIN_2D_PRIM_MOVE_BLOCK_LABELS[
      twin2dPrimSpotBlock(props.nodeStyle, addAt.value.spot, 0)
    ],
)

/**
 * 计算指定层级对应的左侧缩进值。
 * @param depth 节点层级深度
 */
function indent(depth: number): string {
  return `${depth * INDENT_PX}px`
}

/** 重置拖拽过程中的临时状态。 */
function reset(): void {
  dragging.value = ''
  hovering.value = ''
  blocked.value = ''
}

/**
 * 开始拖拽指定图元行。
 * @param event 拖拽开始事件
 * @param primId 被拖拽的图元标识
 */
function onDragStart(event: DragEvent, primId: string): void {
  dragging.value = primId
  const transfer = event.dataTransfer ?? null
  if (transfer === null) return
  transfer.setData(PRIM_DRAG_MIME, primId)
  transfer.effectAllowed = 'move'
}

/**
 * 处理指针悬停在放置目标上的交互。
 * @param event 拖拽悬停事件
 * @param spot 目标放置位置
 * @param key 目标高亮标识
 */
function onOver(event: DragEvent, spot: Twin2dPrimSpot, key: string): void {
  if (dragging.value === '') return
  const block = twin2dPrimMoveBlock(props.nodeStyle, dragging.value, spot)
  hovering.value = block === 'none' ? key : ''
  blocked.value = TWIN_2D_PRIM_MOVE_BLOCK_LABELS[block]
  if (block === 'none') event.preventDefault()
}

/**
 * 处理指针离开放置目标的交互。
 * @param key 目标高亮标识
 */
function onLeave(key: string): void {
  if (hovering.value === key) hovering.value = ''
  blocked.value = ''
}

/**
 * 在指定放置位置执行图元移动。
 * @param event 放置事件
 * @param spot 目标放置位置
 */
function onDrop(event: DragEvent, spot: Twin2dPrimSpot): void {
  event.preventDefault()
  const primId = dragging.value
  reset()
  if (primId === '') return
  const next = movePrim(props.config, props.nodeStyle, primId, spot)
  if (next !== props.config) emit('change', next)
}

/**
 * 处理悬停在容器图元行上时的放置校验。
 * @param event 拖拽悬停事件
 * @param row 目标图元行
 */
function onOverRow(event: DragEvent, row: Twin2dPrimRow): void {
  if (!row.isBox) return
  onOver(event, { parentId: row.id, index: row.childCount }, `in:${row.id}`)
}

/**
 * 处理放置到容器图元行末尾的操作。
 * @param event 放置事件
 * @param row 目标图元行
 */
function onDropRow(event: DragEvent, row: Twin2dPrimRow): void {
  if (!row.isBox) return
  onDrop(event, { parentId: row.id, index: row.childCount })
}

/**
 * 新增指定类型的图元并切换选中项。
 * @param kind 图元类型
 */
function onAdd(kind: Twin2dPrimKind): void {
  const added = addPrim(
    props.config,
    props.nodeStyle,
    addAt.value.spot,
    TWIN_2D_PRIM_SEEDS[kind],
  )
  if (added.id === null) return
  emit('change', added.config)
  emit('pick', added.id)
}

/**
 * 复制指定图元及其子树并选中新副本。
 * @param primId 目标图元标识
 */
function onDuplicate(primId: string): void {
  const added = duplicatePrim(props.config, props.nodeStyle, primId)
  if (added.id === null) return
  emit('change', added.config)
  emit('pick', added.id)
}

/**
 * 调整指定图元在同层中的绘制顺序。
 * @param primId 目标图元标识
 * @param move 排序方向
 */
function onOrder(primId: string, move: Twin2dOrderMove): void {
  const next = orderPrims(props.config, props.nodeStyle, primId, move)
  if (next !== props.config) emit('change', next)
}

/**
 * 切换指定图元的显示与隐藏状态。
 * @param primId 目标图元标识
 */
function onToggleHidden(primId: string): void {
  const at = findTwin2dPrim(props.nodeStyle.prims, primId)
  if (at === null) return
  const next = updatePrim(props.config, props.nodeStyle, {
    ...at.prim,
    hidden: !at.prim.hidden,
  })
  if (next !== props.config) emit('change', next)
}

/**
 * 删除指定图元及其子树。
 * @param primId 目标图元标识
 */
function onRemove(primId: string): void {
  const at = findTwin2dPrim(props.nodeStyle.prims, primId)
  const next = removePrim(props.config, props.nodeStyle, primId)
  if (next === props.config) return
  emit('change', next)
  if (at !== null && findTwin2dPrim([at.prim], props.selected) !== null) {
    emit('pick', '')
  }
}

// 图元行尾操作按钮配置列表
const ROW_ACTIONS: readonly Twin2dRowAction[] = [
  {
    key: 'copy',
    label: '复制图元及子树',
    icon: 'copy',
    danger: false,
    run: onDuplicate,
  },
  {
    key: 'up',
    label: '在树上上移一格（文档序在前 = 画在下面）',
    icon: 'chevron-up',
    danger: false,
    run: (primId) => onOrder(primId, 'backward'),
  },
  {
    key: 'down',
    label: '在树上下移一格（文档序在后 = 画在上面）',
    icon: 'chevron-down',
    danger: false,
    run: (primId) => onOrder(primId, 'forward'),
  },
  {
    key: 'remove',
    label: '删除图元及子树',
    icon: 'trash',
    danger: true,
    run: onRemove,
  },
]
</script>

<template>
  <div class="flex flex-col gap-1" data-test="prim-tree">
    <DtNotice
      v-if="blocked !== ''"
      intent="warning"
      icon="alert-triangle"
      data-test="prim-block"
    >
      {{ blocked }}
    </DtNotice>

    <DtEmpty
      v-if="nodeStyle.prims.length === 0"
      size="inline"
      title="当前样式暂无图元"
      hint="添加矩形或矢量图元，定义节点外观。"
      data-test="prim-empty"
    />

    <template v-for="row in rows" :key="row.key">
      <div
        class="h-1 rounded"
        :class="hovering === `gap:${row.key}` ? 'bg-accent-primary' : ''"
        :style="{ marginLeft: indent(row.depth) }"
        :data-test="`prim-gap-${row.key}`"
        @dragover="onOver($event, row.spot, `gap:${row.key}`)"
        @dragleave="onLeave(`gap:${row.key}`)"
        @drop="onDrop($event, row.spot)"
      />

      <div
        v-if="row.hasRow"
        class="group flex items-center gap-1 rounded border bg-surface-sunken px-1 py-0.5"
        :class="
          hovering === `in:${row.id}`
            ? 'border-accent-primary'
            : 'border-border-subtle'
        "
        :style="{ marginLeft: indent(row.depth) }"
        draggable="true"
        :data-test="`prim-row-${row.id}`"
        @dragstart="onDragStart($event, row.id)"
        @dragend="reset"
        @dragover="onOverRow($event, row)"
        @dragleave="onLeave(`in:${row.id}`)"
        @drop="onDropRow($event, row)"
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center gap-1 rounded px-1 text-left text-2xs"
          :class="
            row.id === selected
              ? 'bg-accent-primary/10 text-accent-on-surface'
              : 'text-text-secondary'
          "
          :aria-pressed="row.id === selected"
          :title="`${row.kindLabel} ${row.id}${row.summary !== '' ? ` · ${row.summary}` : ''}`"
          :data-test="`prim-pick-${row.id}`"
          @click="emit('pick', row.id)"
        >
          <DtIcon :name="row.icon" :size="12" class="shrink-0" />
          <span class="shrink-0">{{ row.kindLabel }}</span>
          <span class="truncate text-text-disabled">{{ row.id }}</span>
          <span
            v-if="row.summary !== '' && row.summary !== row.id"
            class="truncate text-3xs text-text-secondary"
            :data-test="`prim-summary-${row.id}`"
          >
            {{ row.summary }}
          </span>
          <span
            v-if="patchedPrims?.has(row.id)"
            class="h-1.5 w-1.5 shrink-0 rounded-full bg-state-warning"
            title="当前录制变体已覆盖此图元"
            :data-test="`prim-patched-${row.id}`"
          />
          <span
            v-if="lockedPrims?.has(row.id)"
            class="shrink-0 text-3xs text-state-warning-on-surface"
            :data-test="`prim-locked-badge-${row.id}`"
          >
            锁定
          </span>
          <span
            v-if="row.note !== ''"
            class="shrink-0 text-3xs text-text-disabled"
          >
            {{ row.note }}
          </span>
        </button>

        <span
          class="flex shrink-0 items-center transition-all"
          :class="
            row.id === selected || row.hidden || lockedPrims?.has(row.id)
              ? 'max-w-44 opacity-100'
              : 'max-w-0 overflow-hidden opacity-0 group-hover:max-w-44 group-hover:opacity-100 group-focus-within:max-w-44 group-focus-within:opacity-100'
          "
        >
          <DtButton
            v-if="lockedPrims !== undefined"
            size="xs"
            variant="ghost"
            :intent="lockedPrims.has(row.id) ? 'warning' : 'neutral'"
            :icon="lockedPrims.has(row.id) ? 'lock' : 'lock-open'"
            :aria-label="
              lockedPrims.has(row.id) ? '解锁图元' : '锁定图元（点击透传）'
            "
            :title="
              lockedPrims.has(row.id)
                ? '解锁图元，恢复画布点选与拖动'
                : '锁定图元：画布点击直接透传下层，防误选误拖'
            "
            :data-test="`prim-lock-${row.id}`"
            @click="emit('toggleLock', row.id)"
          />

          <DtButton
            size="xs"
            variant="ghost"
            intent="neutral"
            :icon="row.hidden ? 'eye-off' : 'eye'"
            :aria-label="row.hidden ? '显示图元' : '隐藏图元'"
            :title="row.hidden ? '显示图元' : '隐藏图元'"
            :data-test="`prim-vis-${row.id}`"
            @click="onToggleHidden(row.id)"
          />

          <DtButton
            v-for="act in ROW_ACTIONS"
            :key="act.key"
            size="xs"
            variant="ghost"
            :intent="act.danger ? 'danger' : 'primary'"
            :icon="act.icon"
            :aria-label="act.label"
            :title="act.label"
            :data-test="`prim-${act.key}-${row.id}`"
            @click="act.run(row.id)"
          />
        </span>
      </div>
    </template>

    <div class="flex flex-wrap items-center gap-1 pt-1">
      <span class="mr-auto text-3xs text-text-disabled" data-test="prim-add-at">
        {{ addBlocked === '' ? addAt.hint : addBlocked }}
      </span>
      <DtIconButton
        size="sm"
        variant="ghost"
        intent="neutral"
        :disabled="selected === ''"
        tooltip="将所选图元及其子树复制到剪贴板（⌘C）"
        data-test="prim-clip-copy"
        icon="copy"
        label="复制"
        @click="emit('copy')"
      />
      <DtButton
        size="xs"
        variant="ghost"
        intent="neutral"
        title="将剪贴板中的图元粘贴到图元树顶层（⌘V）"
        data-test="prim-clip-paste"
        @click="emit('paste')"
      >
        粘贴
      </DtButton>
      <DtButton
        v-for="kind in TWIN_2D_PRIM_KINDS"
        :key="kind"
        size="xs"
        variant="soft"
        intent="neutral"
        :disabled="addBlocked !== ''"
        :title="`新增一枚${TWIN_2D_PRIM_KIND_LABELS[kind]}`"
        :data-test="`prim-add-${kind}`"
        @click="onAdd(kind)"
      >
        {{ TWIN_2D_PRIM_KIND_LABELS[kind] }}
      </DtButton>
    </div>
  </div>
</template>
