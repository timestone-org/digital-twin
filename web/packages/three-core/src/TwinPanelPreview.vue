<script setup lang="ts">
/** @fileoverview 配置用平面卡片预览组件，支持常规卡片、详情布局与表格布局预览。 */
import { buildDetailTable } from './detailTable'
import type { TwinPanel, TwinPanelValues } from '@dt/twin-config'
import { onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  buildPanelCard,
  paintPanelField,
  type PanelFieldView,
} from './panelCard'
const props = defineProps<{
  panel: TwinPanel
  values: TwinPanelValues
  tableLayout?: boolean
  detailLayout?: boolean
}>()
const host = ref<HTMLDivElement | null>(null)
let views: PanelFieldView[] = []
/** 刷新预览卡片中的实时字段数值。 */
function paint(): void {
  for (const view of views) paintPanelField(view, props.values)
}
/** 按当前卡片配置与布局模式重建预览内容。 */
function build(): void {
  const element = host.value
  if (element === null) return
  element.replaceChildren()
  if (props.detailLayout && !props.panel.fields.length) {
    views = []
    return
  }
  const card = buildPanelCard({
    ...props.panel,
    style: { ...props.panel.style, orient: 'center' },
  })
  views = card.fields
  if (props.tableLayout) card.mount.replaceChildren(buildDetailTable(views))
  element.append(card.mount)
  paint()
}
onMounted(build)
watch([() => props.panel, () => props.tableLayout], build, { flush: 'post' })
watch(() => props.values, paint)
onBeforeUnmount(() => {
  host.value?.replaceChildren()
  views = []
})
</script>
<template>
  <div
    ref="host"
    class="panel-preview"
    :class="{
      'panel-preview--detail': detailLayout,
      'panel-preview--table': tableLayout,
    }"
    role="region"
    aria-label="卡片配置预览"
    tabindex="0"
  />
</template>
<style scoped lang="scss">
@use '@dt/ui/mixins/dashboard-dialog' as dashboard;

.panel-preview {
  box-sizing: border-box;
  flex: 1 1 auto;
  padding: 16px;
  min-width: 0;
  min-height: 0;
  max-height: min(320px, 40dvh);
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;

  &:focus-visible {
    outline: 2px solid var(--accent-primary);
    outline-offset: -2px;
  }
  :deep(.twin-panel-mount) {
    width: 100%;
    height: auto;
    white-space: normal;
  }
  :deep(.twin-panel-mount > .twin-panel) {
    position: relative;
    transform: none;
    min-width: 0;
    max-width: 100%;
    box-sizing: border-box;
  }
}
.panel-preview--detail {
  :deep(.twin-panel-mount > .twin-panel) {
    width: 100%;
  }
  :deep(.twin-panel__body) {
    grid-template-columns: repeat(
      auto-fit,
      minmax(
        min(
          100%,
          max(
            150px,
            calc((100% - (var(--tp-cols) - 1) * var(--tp-gap)) / var(--tp-cols))
          )
        ),
        1fr
      )
    );
  }
  :deep(.twin-panel__line),
  :deep(.twin-panel__hero) {
    flex-wrap: wrap;
  }
  :deep(.twin-panel__label),
  :deep(.twin-panel__value),
  :deep(.twin-panel__unit),
  :deep(.twin-panel__num) {
    min-width: 0;
    max-width: 100%;
    white-space: normal;
    overflow-wrap: anywhere;
  }
}
.panel-preview--table {
  :deep(.twin-detail-table) {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    color: var(--text-primary);
    font-size: 15px;
    line-height: 1.45;
    thead th {
      @include dashboard.table-header;
      position: sticky;
      top: 0;
      z-index: 1;
      font-size: 13px;
      font-weight: 500;
    }
    tr > :first-child {
      text-align: left;
    }
    tr > :last-child {
      text-align: right;
    }
    th,
    td {
      padding: 7px 8px;
    }
    tbody tr {
      @include dashboard.table-rule;
    }
    tbody th {
      font-weight: 400;
      color: var(--text-secondary);
      overflow-wrap: anywhere;
    }
    td {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
    }
    .twin-panel__line,
    .twin-panel__hero {
      justify-content: flex-end;
    }
    .twin-panel__value {
      font: inherit;
      color: var(--tp-tone, var(--text-primary));
    }
    .twin-panel__row:not([data-tone]) .twin-panel__value {
      color: var(--text-primary);
    }
  }
}
</style>
