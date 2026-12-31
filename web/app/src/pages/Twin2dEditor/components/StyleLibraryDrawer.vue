<script setup lang="ts">
/**
 * @fileoverview 样式库管理抽屉，支持节点与连线样式的浏览、筛选、增删复制、恢复内置及导入导出。
 */
import { Twin2dNodeBox, normalizeNodes } from '@dt/twin2d'
import type {
  Twin2dConfig,
  Twin2dEdgeView,
  Twin2dNode,
  Twin2dNodeSize,
  Twin2dNodeStyle,
} from '@dt/twin2d'
import {
  DtButton,
  DtEmpty,
  DtFilePicker,
  DtHelpTip,
  DtIcon,
  DtInput,
  DtModal,
  DtSegmented,
  DtSelect,
  useConfirm,
  useToast,
} from '@dt/ui'
import { computed, ref } from 'vue'
import type { CSSProperties } from 'vue'

import { downloadText } from '@/utils/downloadJson'

import { buildEdgeStyleThumb } from '../scripts/edgeStylePreview'

import type { Twin2dStyleKind } from '../scripts/editorSelection'
import type { Twin2dAdded } from '../scripts/nodeOps'
import {
  twin2dStyleLibFilter,
  twin2dStyleLibRows,
} from '../scripts/styleLibrary'
import type { Twin2dStyleLibRow } from '../scripts/styleLibrary'
import {
  addEdgeStyle,
  addNodeStyle,
  duplicateEdgeStyle,
  duplicateNodeStyle,
  removeEdgeStyle,
  removeNodeStyle,
  restoreBuiltinEdgeStyle,
  restoreBuiltinNodeStyle,
  twin2dEdgeStyleOf,
  twin2dNodeStyleOf,
} from '../scripts/styleOps'
import type { Twin2dStyleRemoval } from '../scripts/styleOps'
import {
  TWIN_2D_IMPORT_MODES,
  exportTwin2dStylePackage,
  importTwin2dStyles,
  readTwin2dStylePackage,
  twin2dFileText,
  twin2dStylePackageText,
} from '../scripts/stylePackage'
import type {
  Twin2dImportMode,
  Twin2dImportReport,
} from '../scripts/stylePackage'
import { twin2dPreviewFit } from '../scripts/stylePreview'

/** 样式库列表筛选类型。 */
type LibFilter = 'all' | 'styles' | 'edgeStyles' | 'custom'

/** 节点样式缩略图渲染数据。 */
interface StyleThumb {
  node: Twin2dNode
  style: Twin2dNodeStyle
  fit: CSSProperties
}

const props = withDefaults(
  defineProps<{
    /** 抽屉是否处于打开状态。 */
    open: boolean
    /** 当前完整的 2D 孪生配置。 */
    config: Twin2dConfig
    /** 导出样式包文件名（不含扩展名）。 */
    fileName?: string
  }>(),
  { fileName: 'twin2d-styles' },
)

const emit = defineEmits<{
  'update:open': [open: boolean]
  /** 提交样式变更后的完整配置。 */
  change: [config: Twin2dConfig]
  /** 请求选中并聚焦指定样式。 */
  focus: [kind: Twin2dStyleKind, id: string]
  /** 请求打开节点样式可视化工作台。 */
  openStudio: [id: string]
  /** 请求打开连线样式可视化工作台。 */
  openEdgeStudio: [id: string]
}>()

const THUMB_BOX: Twin2dNodeSize = { w: 52, h: 34 } // 缩略图容器尺寸
const THUMB_MAX_ZOOM = 1.6 // 缩略图最大放大倍率

// 样式库筛选标签选项
const FILTER_OPTIONS = [
  { value: 'all', label: '全部' },
  { value: 'styles', label: '节点样式' },
  { value: 'edgeStyles', label: '连线样式' },
  { value: 'custom', label: '已自定义' },
] as const

// 导入冲突处理模式文案映射
const MODE_LABELS: Readonly<Record<Twin2dImportMode, string>> = {
  rename: '重命名后导入（推荐）',
  overwrite: '覆盖已有样式',
  skip: '跳过冲突样式',
}

// 导入冲突处理下拉选项
const MODE_OPTIONS = TWIN_2D_IMPORT_MODES.map((value) => ({
  value,
  label: MODE_LABELS[value],
}))

const toast = useToast()
const confirm = useConfirm()
const keyword = ref('')
const filter = ref<LibFilter>('all')
const mode = ref<Twin2dImportMode>('rename')

const allRows = computed<readonly Twin2dStyleLibRow[]>(() =>
  twin2dStyleLibRows(props.config),
)

const rows = computed<readonly Twin2dStyleLibRow[]>(() => {
  const byCategory = allRows.value.filter((row) => {
    if (filter.value === 'all') return true
    if (filter.value === 'custom') return row.origin !== 'builtin'
    return row.kind === filter.value
  })
  return twin2dStyleLibFilter(byCategory, keyword.value)
})

/** 附带缩略图数据的样式库列表行。 */
interface LibRowItem {
  row: Twin2dStyleLibRow
  thumb: StyleThumb | null
  edgeThumb: Twin2dEdgeView | null
}

/** 为当前可见行附带节点或连线样式缩略图。 */
const rowItems = computed<readonly LibRowItem[]>(() =>
  rows.value.map((row) => {
    if (row.kind !== 'styles') {
      const edgeStyle = twin2dEdgeStyleOf(props.config, row.id)
      return {
        row,
        thumb: null,
        edgeThumb: edgeStyle === null ? null : buildEdgeStyleThumb(edgeStyle),
      }
    }
    const style = twin2dNodeStyleOf(props.config, row.id)
    if (style === null) return { row, thumb: null, edgeThumb: null }
    const previewNode = normalizeNodes([{ id: style.id, styleId: style.id }])[0]
    if (previewNode === undefined) return { row, thumb: null, edgeThumb: null }
    return {
      row,
      thumb: {
        node: previewNode,
        style,
        fit: twin2dPreviewFit(THUMB_BOX, style.size, THUMB_MAX_ZOOM),
      },
      edgeThumb: null,
    }
  }),
)

/**
 * 切换样式库分类筛选条件。
 * @param value 选中的筛选值
 */
function onFilter(value: string): void {
  const found = FILTER_OPTIONS.find((item) => item.value === value)
  if (found !== undefined) filter.value = found.value
}

/**
 * 若配置发生变化则向上抛出新配置。
 * @param next 更新后的配置
 */
function push(next: Twin2dConfig): void {
  if (next !== props.config) emit('change', next)
}

/**
 * 聚焦指定节点样式并关闭抽屉进入工作台。
 * @param id 节点样式 ID
 */
function openStudioFor(id: string): void {
  emit('focus', 'styles', id)
  emit('openStudio', id)
  emit('update:open', false)
}

/**
 * 聚焦指定连线样式并关闭抽屉进入工作台。
 * @param id 连线样式 ID
 */
function openEdgeStudioFor(id: string): void {
  emit('focus', 'edgeStyles', id)
  emit('openEdgeStudio', id)
  emit('update:open', false)
}

/**
 * 处理样式新增或复制完成后的配置提交与导航。
 * @param kind 样式类型
 * @param added 新增操作结果
 */
function landed(kind: Twin2dStyleKind, added: Twin2dAdded): void {
  push(added.config)
  if (added.id === null) return
  if (kind === 'styles') return openStudioFor(added.id)
  emit('focus', kind, added.id)
}

/** 新建节点样式并打开节点样式工作台。 */
function onAddNodeStyle(): void {
  landed('styles', addNodeStyle(props.config, { name: '新样式' }))
}

/** 新建连线样式并聚焦该样式。 */
function onAddEdgeStyle(): void {
  landed('edgeStyles', addEdgeStyle(props.config, { name: '新连线样式' }))
}

/**
 * 复制指定样式行对应的样式定义。
 * @param row 目标样式行
 */
function onDuplicate(row: Twin2dStyleLibRow): void {
  if (row.kind === 'styles') {
    const source = twin2dNodeStyleOf(props.config, row.id)
    if (source !== null) {
      landed(row.kind, duplicateNodeStyle(props.config, source))
    }
    return
  }
  const source = twin2dEdgeStyleOf(props.config, row.id)
  if (source !== null) {
    landed(row.kind, duplicateEdgeStyle(props.config, source))
  }
}

/**
 * 经用户确认后恢复指定自定义覆盖样式对应的内置默认定义。
 * @param row 目标样式行
 */
async function onRestore(row: Twin2dStyleLibRow): Promise<void> {
  const ok = await confirm.ask({
    title: '恢复内置样式',
    message: `恢复后将清除当前图对样式「${row.name}」的自定义修改，还原为内置默认定义。`,
    confirmText: '恢复默认',
    danger: true,
  })
  if (!ok) return
  push(
    row.kind === 'styles'
      ? restoreBuiltinNodeStyle(props.config, row.id)
      : restoreBuiltinEdgeStyle(props.config, row.id),
  )
}

/**
 * 删除指定自定义样式，正在被引用时先经用户确认并在删除后提示悬空引用。
 * @param row 目标样式行
 */
async function onRemove(row: Twin2dStyleLibRow): Promise<void> {
  if (row.usedBy > 0) {
    const ok = await confirm.ask({
      title: '删除样式',
      message: `样式「${row.name}」当前正被 ${row.usedBy} 个对象引用，删除后这些对象将因缺少样式无法正常显示。`,
      confirmText: '删除',
      danger: true,
    })
    if (!ok) return
  }
  const removal: Twin2dStyleRemoval =
    row.kind === 'styles'
      ? removeNodeStyle(props.config, row.id)
      : removeEdgeStyle(props.config, row.id)
  push(removal.config)
  if (removal.dangling.length > 0) {
    toast.error(
      `样式已删除，${removal.dangling.length} 个引用对象因缺少样式无法显示`,
    )
  }
}

/** 导出当前文档中的自定义样式包文件。 */
function onExport(): void {
  const pkg = exportTwin2dStylePackage(
    props.config.styles,
    props.config.edgeStyles,
  )
  if (pkg.styles.length + pkg.edgeStyles.length === 0) {
    toast.error('当前图暂无可导出的自定义样式。')
    return
  }
  downloadText(twin2dStylePackageText(pkg), props.fileName)
}

/**
 * 格式化单类样式的导入结果摘要文本。
 * @param what 样式类别名称
 * @param report 导入结果统计
 */
function reportText(what: string, report: Twin2dImportReport): string {
  const parts = [`新增 ${report.added.length}`]
  if (report.renamed.length > 0) parts.push(`改名 ${report.renamed.length}`)
  if (report.overwritten.length > 0) {
    parts.push(`覆盖 ${report.overwritten.length}`)
  }
  if (report.skipped.length > 0) parts.push(`跳过 ${report.skipped.length}`)
  return `${what} ${parts.join(' · ')}`
}

/**
 * 读取并按当前冲突策略导入样式包文件。
 * @param file 待导入的样式包文件
 */
async function importFrom(file: File): Promise<void> {
  const text = await twin2dFileText(file)
  if (text === null) {
    toast.error('文件读取失败，请检查文件格式。')
    return
  }
  const read = readTwin2dStylePackage(text)
  if (!read.ok) {
    toast.error(read.reason)
    return
  }
  if (mode.value === 'overwrite') {
    const ok = await confirm.ask({
      title: '覆盖已有样式',
      message:
        '覆盖模式将替换当前图中同 ID 的样式定义，并同时影响引用这些样式的节点与连线。',
      confirmText: '覆盖导入',
      danger: true,
    })
    if (!ok) return
  }
  const result = importTwin2dStyles(props.config, read.pkg, mode.value)
  push(result.config)
  const dropped =
    read.dropped > 0 ? `，已跳过 ${read.dropped} 条无法解析的样式` : ''
  toast.success(
    `${reportText('节点样式', result.styles)}；${reportText(
      '连线样式',
      result.edgeStyles,
    )}${dropped}`,
  )
}

/**
 * 处理文件选择结果并导入首个样式包文件。
 * @param files 用户选择的文件列表
 */
function onPickFile(files: readonly File[]): void {
  const first = files[0]
  if (first !== undefined) void importFrom(first)
}

/** 关闭样式库抽屉。 */
function close(): void {
  emit('update:open', false)
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="样式库"
    description="统一管理内置样式和当前图的自定义样式。节点样式与连线样式均支持进入可视化工作台编辑，已修改的内置样式可随时恢复。"
    width="48rem"
    data-test="style-library"
    @update:model-value="emit('update:open', $event)"
  >
    <div class="flex flex-col gap-3">
      <div class="flex flex-wrap items-end gap-2">
        <DtInput
          v-model="keyword"
          size="sm"
          label="搜索"
          placeholder="按样式名称或 ID 搜索"
          class="min-w-40 flex-1"
          data-test="style-lib-search"
        />
        <DtButton
          size="sm"
          variant="outline"
          intent="primary"
          icon="plus"
          data-test="style-lib-add-node"
          @click="onAddNodeStyle"
        >
          新建节点样式
        </DtButton>
        <DtButton
          size="sm"
          variant="outline"
          intent="primary"
          icon="plus"
          data-test="style-lib-add-edge"
          @click="onAddEdgeStyle"
        >
          新建连线样式
        </DtButton>
        <DtButton
          size="sm"
          variant="outline"
          intent="neutral"
          icon="download"
          data-test="style-lib-export"
          @click="onExport"
        >
          导出样式包
        </DtButton>
      </div>

      <DtSegmented
        :model-value="filter"
        :options="FILTER_OPTIONS"
        size="sm"
        aria-label="样式库筛选"
        data-test="style-lib-filter"
        @update:model-value="onFilter"
      />

      <DtSelect
        v-model="mode"
        :options="MODE_OPTIONS"
        size="sm"
        label="样式 ID 冲突处理"
        hint="覆盖已有样式会同时影响引用该样式的节点或连线。"
        class="min-w-0"
        data-test="style-lib-mode"
      >
        <template #label-extra>
          <DtHelpTip
            label="样式 ID 冲突处理说明"
            text="导入样式与现有样式的 ID 相同时，重命名可保留两份样式，跳过则仅保留原样式。"
          />
        </template>

        <template #actions>
          <DtFilePicker
            accept="application/json,.json"
            label="导入样式包"
            size="sm"
            data-test="style-lib-import"
            @select="onPickFile"
          />
        </template>
      </DtSelect>

      <DtEmpty
        v-if="rows.length === 0"
        size="inline"
        icon="palette"
        title="没有匹配的样式"
        hint="请调整搜索关键词或切换筛选标签。"
        data-test="style-lib-empty"
      />
      <ul v-else class="flex flex-col gap-1.5" data-test="style-lib-rows">
        <li
          v-for="item in rowItems"
          :key="item.row.key"
          class="flex items-center gap-2 rounded border border-border-subtle px-2 py-1.5"
          :data-test="`style-lib-row-${item.row.key}`"
        >
          <span
            v-if="item.thumb !== null"
            class="t2lib-thumb"
            :data-test="`style-lib-thumb-${item.row.id}`"
          >
            <span class="t2lib-fit" :style="item.thumb.fit">
              <Twin2dNodeBox
                :node="item.thumb.node"
                :node-style="item.thumb.style"
                :id-prefix="`lib-${item.row.id}`"
              />
            </span>
          </span>
          <span
            v-else-if="item.edgeThumb !== null"
            class="t2lib-edge-chip"
            :style="{ color: item.edgeThumb.accent }"
            :data-test="`style-lib-edge-thumb-${item.row.id}`"
          >
            <svg viewBox="0 0 52 34" width="52" height="34" aria-hidden="true">
              <path
                v-for="stroke in item.edgeThumb.strokes"
                :key="stroke.id"
                v-bind="stroke.attrs"
                :d="item.edgeThumb.path"
              />
              <polygon
                v-for="marker in item.edgeThumb.markers"
                :key="marker.id"
                v-bind="marker.attrs"
              />
            </svg>
          </span>
          <span v-else class="t2lib-edge-chip">
            <DtIcon name="link" :size="14" />
          </span>

          <button
            type="button"
            class="flex min-w-0 flex-1 flex-col text-left leading-tight"
            :title="`${item.row.name} · ${item.row.note}`"
            :data-test="`style-lib-open-${item.row.key}`"
            @click="emit('focus', item.row.kind, item.row.id)"
          >
            <span class="truncate text-xs text-text-primary">{{
              item.row.name
            }}</span>
            <span class="truncate text-3xs text-text-disabled">{{
              item.row.note
            }}</span>
          </button>
          <span class="shrink-0 text-3xs text-text-disabled">
            {{ item.row.originLabel }} · {{ item.row.usedBy }} 个在用
          </span>
          <DtButton
            v-if="item.row.kind === 'styles'"
            size="xs"
            variant="soft"
            intent="primary"
            icon="pencil"
            aria-label="可视化编辑"
            title="进入可视化样式工作台编辑"
            :data-test="`style-lib-edit-${item.row.key}`"
            @click="openStudioFor(item.row.id)"
          >
            编辑
          </DtButton>
          <DtButton
            v-else
            size="xs"
            variant="soft"
            intent="primary"
            icon="pencil"
            aria-label="可视化编辑连线样式"
            title="进入连线样式可视化工作台编辑"
            :data-test="`style-lib-edit-edge-${item.row.id}`"
            @click="openEdgeStudioFor(item.row.id)"
          >
            编辑
          </DtButton>
          <DtButton
            size="xs"
            variant="ghost"
            intent="primary"
            icon="copy"
            aria-label="复制样式"
            title="复制样式"
            :data-test="`style-lib-copy-${item.row.key}`"
            @click="onDuplicate(item.row)"
          />
          <DtButton
            v-if="item.row.canRestore"
            size="xs"
            variant="ghost"
            intent="neutral"
            icon="refresh-cw"
            aria-label="恢复内置"
            title="移除当前图的自定义设置，恢复内置样式"
            :data-test="`style-lib-restore-${item.row.key}`"
            @click="onRestore(item.row)"
          />
          <DtButton
            v-if="item.row.canRemove"
            size="xs"
            variant="ghost"
            intent="danger"
            icon="trash"
            aria-label="删除样式"
            :title="
              item.row.usedBy === 0
                ? '删除样式'
                : `删除样式（当前有 ${item.row.usedBy} 个对象引用）`
            "
            :data-test="`style-lib-remove-${item.row.key}`"
            @click="onRemove(item.row)"
          />
        </li>
      </ul>
    </div>

    <template #footer>
      <DtButton variant="outline" intent="neutral" @click="close">
        关闭
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.t2lib-thumb {
  position: relative;
  flex: none;
  width: 52px;
  height: 34px;
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  pointer-events: none;
}

.t2lib-fit {
  position: absolute;
  top: 50%;
  left: 50%;
}

.t2lib-edge-chip {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 52px;
  height: 34px;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-sm);
  background: var(--surface-sunken);
  color: var(--text-secondary);
}
</style>
