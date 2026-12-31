<script setup lang="ts">
/** @fileoverview 自定义卡片编辑页，提供结构管理、预览与字段编辑功能以修改指定大屏节点的卡片配置。 */
import type { ConfigField } from '@dt/contracts'
import { getCardPart, getModule, readText } from '@dt/modules'
import { resolveModuleConfig, type GetModuleManifest } from '@dt/runtime'
import {
  DtButton,
  DtNotice,
  DtSpinner,
  DtResizableLayout,
  useConfirm,
  useToast,
  DtIconButton,
} from '@dt/ui'
import { computed, onBeforeUnmount, onMounted, provide, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import { installDashboardModules } from '@/bootstrap/dashboard'
import { AppShell } from '@/components/layout'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { useSubEditorRouteGuard } from '@/features/dashboard/useSubEditorRouteGuard'
import { CONFIG_FORM_ROOT } from '@/features/dashboard/configForm'
import { useWorkspacePage } from '@/features/workspace/context'
import { ownsKeyboard } from '@/utils/keyboardOwner'
import CardPreviewStage from './components/CardPreviewStage.vue'
import FieldsPane from './components/FieldsPane.vue'
import StructurePane from './components/StructurePane.vue'
import type { StructureRow } from './scripts/structureRows'
import {
  CELLS_KEY,
  PARTS_KEY,
  addCell,
  addPart,
  cellsOf,
  moveCell,
  movePart,
  partRowNote,
  partsOf,
  removeCell,
  removeCellBindings,
  removePart,
  setRowField,
  swapCellBindings,
} from './scripts/cardDraft'
import { useCardEditorPage } from './scripts/useCardEditorPage'

installDashboardModules()

const route = useRoute()
const toast = useToast()
const confirm = useConfirm()
const workspacePage = useWorkspacePage()

const dashboardId = computed(() => String(route.params.dashboardId ?? ''))
const nodeId = computed(() => String(route.params.nodeId ?? ''))

const page = useCardEditorPage(
  () => dashboardId.value,
  () => nodeId.value,
)

/** 当前选中项标识。 */
const activeKey = ref('part:0')
const backdrop = ref('screen')

/**
 * 按模块类型获取模块清单。
 * @param moduleType 模块类型
 */
const getManifest: GetModuleManifest = (moduleType: string) =>
  getModule(moduleType)

const moduleType = computed(() => page.node.value?.moduleType ?? '')
const manifest = computed(() => getModule(moduleType.value))
const resolved = computed(() =>
  resolveModuleConfig(manifest.value, page.node.value?.configJson ?? {}),
)
provide(
  CONFIG_FORM_ROOT,
  computed(() => ({
    schema: manifest.value?.configSchema ?? [],
    configs: [resolved.value],
  })),
)
/** 当前编辑的卡片配置，缺失部件或数据格列表时补齐默认值。 */
const config = computed<Record<string, unknown>>(() => {
  const stored = page.node.value?.configJson ?? {}
  return {
    ...stored,
    [PARTS_KEY]: resolved.value[PARTS_KEY],
    [CELLS_KEY]: resolved.value[CELLS_KEY],
  }
})

const size = computed(() => ({
  width: page.node.value?.w ?? manifest.value?.defaultSize.width ?? 420,
  height: page.node.value?.h ?? manifest.value?.defaultSize.height ?? 220,
}))

/**
 * 获取指定配置表的行字段声明。
 * @param key 配置表键名
 */
function itemSchemaOf(key: string): readonly ConfigField[] {
  return (
    manifest.value?.configSchema.find((field) => field.key === key)
      ?.itemSchema ?? []
  )
}

const partRows = computed<StructureRow[]>(() => {
  const schema = itemSchemaOf(PARTS_KEY)
  const kindOptions = schema.find((field) => field.key === 'kind')?.options
  return partsOf(config.value).map((row, index) => {
    const kind = readText(row.kind)
    const found = kindOptions?.find((one) => one.value === kind)
    return {
      key: `part:${String(index)}`,
      label: found?.label ?? kind,
      note: partRowNote(row, schema),
      icon: 'layers',
    }
  })
})

const cellRows = computed<StructureRow[]>(() =>
  cellsOf(config.value).map((row, index) => ({
    key: `cell:${String(index)}`,
    label: readText(row.label) || `第 ${String(index + 1)} 格`,
    note: readText(row.unit),
    icon: 'table',
  })),
)

/** 当前选中项对应的配置表键名与行下标。 */
const active = computed(() => {
  const [head, at] = activeKey.value.split(':')
  const index = Number(at)
  if (!Number.isInteger(index)) return null
  const key = head === 'part' ? PARTS_KEY : head === 'cell' ? CELLS_KEY : ''
  return key === '' ? null : { key, index }
})

const activeRow = computed<Record<string, unknown>>(() => {
  const hit = active.value
  if (hit === null) return {}
  const rows =
    hit.key === PARTS_KEY ? partsOf(config.value) : cellsOf(config.value)
  return rows[hit.index] ?? {}
})

/** 当前选中项对应的表单字段声明。 */
const activeSchema = computed<readonly ConfigField[]>(() =>
  active.value === null ? [] : itemSchemaOf(active.value.key),
)

const activeTitle = computed<string>(() => {
  const hit = active.value
  if (hit === null) return ''
  const rows: readonly StructureRow[] =
    hit.key === PARTS_KEY ? partRows.value : cellRows.value
  return rows[hit.index]?.label ?? ''
})

const activeHelp = computed(() => {
  const hit = active.value
  if (hit === null || hit.key !== PARTS_KEY) return ''
  const kind = readText(partsOf(config.value)[hit.index]?.kind)
  return getCardPart(kind)?.hint ?? ''
})

/**
 * 更新当前卡片的配置草稿。
 * @param next 新配置对象
 */
function write(next: Record<string, unknown>): void {
  page.setConfig(next)
}

/**
 * 更新当前选中项的单个字段值。
 * @param field 字段键名
 * @param value 新字段值
 */
function onUpdate(field: string, value: unknown): void {
  const hit = active.value
  if (hit === null) return
  write(setRowField(config.value, hit.key, hit.index, field, value))
}

/** 在部件列表末尾新增默认部件并选中。 */
function onAddPart(): void {
  const kinds = itemSchemaOf(PARTS_KEY).find((one) => one.key === 'kind')
  const first = readText(kinds?.options?.[0]?.value)
  if (first === '') return
  write(addPart(config.value, first))
  activeKey.value = `part:${String(partsOf(config.value).length - 1)}`
}

/**
 * 删除指定位置的部件并重置选中项。
 * @param index 部件下标
 */
function onRemovePart(index: number): void {
  write(removePart(config.value, index))
  activeKey.value = 'part:0'
}

/**
 * 按偏移量移动指定部件并保持选中。
 * @param index 部件下标
 * @param delta 移动偏移量
 */
function onMovePart(index: number, delta: number): void {
  write(movePart(config.value, index, delta))
  activeKey.value = `part:${String(index + delta)}`
}

const activeCellIndex = computed<number | null>(() =>
  active.value?.key === CELLS_KEY ? active.value.index : null,
)

/**
 * 按偏移量移动指定数据格，同步交换格绑定并保持选中跟随。
 * @param index 数据格下标
 * @param delta 移动偏移量
 */
function onMoveCell(index: number, delta: number): void {
  const to = index + delta
  const nextConfig = moveCell(config.value, index, delta)
  if (nextConfig === config.value) return
  const nextBindings = swapCellBindings(
    page.node.value?.bindings ?? [],
    index,
    to,
  )
  if (typeof page.setDraft === 'function') {
    page.setDraft(nextConfig, nextBindings)
  } else {
    write(nextConfig)
  }
  activeKey.value = `cell:${String(to)}`
}

/**
 * 选中预览舞台中被点击的数据格。
 * @param index 被点击的数据格下标
 */
function onSelectPreviewCell(index: number): void {
  if (index >= 0 && index < cellRows.value.length) {
    activeKey.value = `cell:${String(index)}`
  }
}

/**
 * 处理全局撤销与重做快捷键。
 * @param event 键盘事件
 */
function onEditorKeydown(event: KeyboardEvent): void {
  if (workspacePage?.active.value === false) return
  if (ownsKeyboard(event.target)) return
  if (!(event.metaKey || event.ctrlKey)) return
  const key = event.key.toLowerCase()
  if (key === 'z' && !event.shiftKey && page.canUndo.value) {
    event.preventDefault()
    page.undo()
  } else if (
    ((key === 'z' && event.shiftKey) || key === 'y') &&
    page.canRedo.value
  ) {
    event.preventDefault()
    page.redo()
  }
}

/** 在数据格列表末尾新增一个数据格。 */
function onAddCell(): void {
  write(addCell(config.value))
}

/**
 * 确认后删除指定数据格并同步移除该格绑定、前移后续单元格绑定索引。
 * @param index 数据格下标
 */
async function onRemoveCell(index: number): Promise<void> {
  const ok = await confirm.ask({
    title: '删除当前单元格',
    message:
      '删除后，后续单元格的数据绑定将依次前移一格。请在大屏编辑器中核对点位绑定。',
    confirmText: '删除',
    danger: true,
  })
  if (!ok) return
  const nextConfig = removeCell(config.value, index)
  if (nextConfig === config.value) return
  const nextBindings = removeCellBindings(
    page.node.value?.bindings ?? [],
    index,
  )
  if (typeof page.setDraft === 'function') {
    page.setDraft(nextConfig, nextBindings)
  } else {
    write(nextConfig)
  }
  activeKey.value = 'cell:0'
}

/** 保存当前卡片配置并提示结果。 */
async function save(): Promise<void> {
  if (await page.save()) toast.success('已保存')
}

/** 重新加载服务端配置，存在未保存修改时先请求确认。 */
async function reload(): Promise<void> {
  if (page.isDirty.value) {
    const ok = await confirm.ask({
      title: '重新加载',
      message: '重新加载将使用服务器版本覆盖当前未保存的修改。',
      confirmText: '重新加载',
      danger: true,
    })
    if (!ok) return
  }
  await page.load()
}

const backTo = computed(() => `/dashboards/${dashboardId.value}/edit`)

watch([dashboardId, nodeId], () => {
  activeKey.value = 'part:0'
  void page.load()
})
onMounted(() => {
  window.addEventListener('keydown', onEditorKeydown)
  void page.load()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onEditorKeydown)
  page.dispose()
})
useUnsavedGuard(() => page.isDirty.value)
useSubEditorRouteGuard(() => page.isDirty.value, {
  title: '放弃未保存的修改？',
  message: '离开后，当前卡片中未保存的修改将丢失。',
  confirmText: '离开',
  danger: true,
})
</script>

<template>
  <AppShell
    title="自定义卡片"
    :subtitle="manifest?.displayName ?? ''"
    :back-to="backTo"
    back-label="回大屏"
  >
    <template #actions>
      <div class="flex items-center gap-1.5">
        <DtIconButton
          size="sm"
          variant="ghost"
          icon="undo"
          label="撤销"
          tooltip="撤销（⌘Z / Ctrl+Z）"
          data-test="undo-card"
          :disabled="!page.canUndo.value"
          @click="page.undo()"
        />
        <DtIconButton
          size="sm"
          variant="ghost"
          icon="redo"
          label="重做"
          tooltip="重做（⇧⌘Z / Ctrl+Y）"
          data-test="redo-card"
          :disabled="!page.canRedo.value"
          @click="page.redo()"
        />
        <span
          class="px-1.5 text-xs"
          :class="
            page.isDirty.value ? 'text-state-warning' : 'text-text-disabled'
          "
        >
          {{ page.isDirty.value ? '● 未保存' : '● 已保存' }}
        </span>
        <DtButton
          size="sm"
          :loading="page.saving.value"
          :disabled="!page.isDirty.value || page.conflict.value !== null"
          data-test="save-card"
          variant="solid"
          intent="primary"
          icon="save"
          @click="save"
        >
          保存
        </DtButton>
      </div>
    </template>

    <div class="flex h-full min-h-0 flex-col gap-2">
      <DtNotice v-if="page.conflict.value !== null" intent="warning">
        {{ page.conflict.value }}
        <DtButton
          size="sm"
          variant="outline"
          data-test="reload-card"
          @click="reload"
        >
          重新加载
        </DtButton>
      </DtNotice>
      <DtNotice v-else-if="page.error.value !== null" intent="danger">
        {{ page.error.value }}
      </DtNotice>

      <div
        v-if="page.loading.value"
        class="flex flex-1 items-center justify-center"
      >
        <DtSpinner />
      </div>
      <DtResizableLayout
        v-else-if="page.node.value !== null"
        class="min-h-0 flex-1"
        storage-key="dt.card-editor.layout"
        :stack-at="720"
        :panes="[
          { id: 'structure', label: '结构', size: 20, minSize: 180 },
          { id: 'preview', label: '预览', size: 55, minSize: 280 },
          { id: 'fields', label: '字段', size: 25, minSize: 220 },
        ]"
      >
        <template #structure>
          <StructurePane
            class="min-h-0 flex-1 overflow-y-auto pr-2"
            :parts="partRows"
            :cells="cellRows"
            :active-key="activeKey"
            :can-remove-part="partRows.length > 1"
            :can-remove-cell="cellRows.length > 1"
            @select="activeKey = $event"
            @add-part="onAddPart"
            @add-cell="onAddCell"
            @remove-part="onRemovePart"
            @remove-cell="onRemoveCell"
            @move-part="onMovePart"
            @move-cell="onMoveCell"
          />
        </template>
        <template #preview>
          <CardPreviewStage
            v-model:backdrop="backdrop"
            :dashboard="page.dashboard.value"
            class="min-h-0 min-w-0 flex-1"
            :module-type="moduleType"
            :config="config"
            :get-manifest="getManifest"
            :width="size.width"
            :height="size.height"
            :active-cell-index="activeCellIndex"
            @select-cell="onSelectPreviewCell"
          />
        </template>
        <template #fields>
          <FieldsPane
            class="min-h-0 flex-1 pl-2"
            :schema="activeSchema"
            :row="activeRow"
            :title="activeTitle"
            :help="activeHelp"
            @update="onUpdate"
          />
        </template>
      </DtResizableLayout>
    </div>
  </AppShell>
</template>
