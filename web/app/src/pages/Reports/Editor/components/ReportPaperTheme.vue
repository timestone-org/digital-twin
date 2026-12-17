<script setup lang="ts">
/**
 * @fileoverview 报告编辑器外壳：Umo 主题映射、页眉页脚纸面预览与正文排版，
 * 数值与 Word 生成器一一对应（services/typography.py、table_layout.py、chart_theme.py）。
 */
import { computed } from 'vue'
import type { ReportPage } from '@dt/contracts'
import { paperFontStack, REPORT_DEFAULT_PAGE } from '../scripts/paperFont'
import { formatHeaderFooterCss } from '../scripts/umoConfig'
import { REPORT_TABLE_COLORS } from '@/features/reports/scripts/reportChartTheme'

const props = withDefaults(
  defineProps<{
    page: ReportPage
    period?: string
  }>(),
  { period: '' },
)

const paperStyle = computed(() => ({
  '--report-body-font': paperFontStack(
    props.page.font_family ?? REPORT_DEFAULT_PAGE.fontFamily,
  ),
  '--report-body-size': `${props.page.font_size_pt ?? REPORT_DEFAULT_PAGE.fontSizePt}pt`,
  '--report-table-border': REPORT_TABLE_COLORS.border,
  '--report-table-head': REPORT_TABLE_COLORS.head,
  '--report-table-zebra': REPORT_TABLE_COLORS.zebra,
  '--report-header-text': formatHeaderFooterCss(
    props.page.header,
    props.period,
  ),
  '--report-footer-text': formatHeaderFooterCss(
    props.page.footer,
    props.period,
  ),
  '--report-margin-left': `${props.page.margins_cm?.left ?? 3.18}cm`,
  '--report-margin-right': `${props.page.margins_cm?.right ?? 3.18}cm`,
}))
</script>

<template>
  <div class="umo-dt-theme" :style="paperStyle">
    <slot />
  </div>
</template>

<style lang="scss">
.umo-dt-theme {
  height: 100%;
  min-height: 0;
  overflow: hidden;
  border: 1px solid var(--card-border);
  border-radius: var(--card-radius);
  --umo-container-background: var(--surface-base);
  --umo-color-white: var(--surface-panel);
  --umo-color-black: var(--text-primary);
  --umo-button-hover-background: var(--surface-raised);
  --umo-mask-color: var(--surface-overlay);
  --umo-shadow: var(--fx-shadow-menu);
  --umo-font-family: var(--font-sans);
  --td-font-family: var(--font-sans);
  --umo-text-color: var(--text-primary);
  --umo-text-color-light: var(--text-secondary);
  --umo-text-color-disabled: var(--text-disabled);
  --umo-border-color: var(--border-default);
  --umo-border-color-light: var(--border-subtle);
  --umo-border-color-dark: var(--border-strong);
  --umo-primary-color: var(--accent-primary);
  --umo-error-color: var(--state-danger);
  --umo-warning-color: var(--state-warning);
  --umo-radius: var(--radius-sm);
  --umo-radius-medium: var(--radius-md);
  --umo-scrollbar-thumb-color: var(--border-default);
  --umo-scrollbar-thumb-hover-color: var(--border-hover);
}

.umo-dt-theme > * {
  height: 100%;
}

.umo-dt-theme .umo-page-content {
  color: var(--fx-const-ink);
  background: var(--fx-const-paper);
}

/* 开源版 Umo 无内置页眉/页脚编辑带，把模板的页眉页脚文本原位投射到上下页边距带。 */
.umo-dt-theme .umo-page-node-header,
.umo-dt-theme .umo-page-node-footer {
  position: relative;
}

.umo-dt-theme .umo-page-node-header::after {
  content: var(--report-header-text);
  position: absolute;
  inset-inline: var(--report-margin-left) var(--report-margin-right);
  bottom: 0.45cm;
  font-family: var(--report-body-font);
  font-size: 9pt;
  line-height: 1.3;
  text-align: center;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.umo-dt-theme .umo-page-node-footer::after {
  content: var(--report-footer-text);
  position: absolute;
  inset-inline: var(--report-margin-left) var(--report-margin-right);
  top: 0.45cm;
  font-family: var(--report-body-font);
  font-size: 9pt;
  line-height: 1.3;
  text-align: center;
  color: var(--text-secondary);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  pointer-events: none;
}

.umo-dt-theme .umo-editor-content .umo-editor {
  font-family: var(--report-body-font);
  font-size: var(--report-body-size);
  line-height: 1.65;
}

/* 以下数值与 services/typography.py、table_layout.py 逐项对应。 */
.umo-dt-theme .umo-editor-content .umo-editor > * + *:not(.umo-floating-node) {
  margin-top: 6pt;
}

.umo-dt-theme .umo-editor-content :is(h1, h2, h3, h4, h5, h6) {
  color: var(--fx-const-ink);
  font-weight: 700;
  line-height: 1.4;
}

.umo-dt-theme .umo-editor-content .umo-editor > :is(h1, h2) {
  margin-top: 16pt;
}

.umo-dt-theme .umo-editor-content .umo-editor > :is(h3, h4, h5, h6) {
  margin-top: 10pt;
}

.umo-dt-theme .umo-editor-content h1 {
  font-size: 18pt;
}

.umo-dt-theme .umo-editor-content h2 {
  font-size: 15pt;
}

.umo-dt-theme .umo-editor-content h3 {
  font-size: 13pt;
}

.umo-dt-theme .umo-editor-content h4 {
  font-size: 12pt;
}

.umo-dt-theme .umo-editor-content :is(h5, h6) {
  font-size: 11pt;
}

/* Word 把正文第一段一级标题设为「标题」样式：22pt 居中。 */
.umo-dt-theme .umo-editor-content .umo-editor > h1:first-child {
  margin-top: 0;
  margin-bottom: 8pt;
  font-size: 22pt;
  text-align: center;
}

.umo-dt-theme .umo-page-break {
  position: relative;
  margin: 12pt 0;
  border-top: 1.5px dashed var(--accent-primary);
}

.umo-dt-theme .umo-node-toc {
  border: 1px dashed
    color-mix(in srgb, var(--fx-const-ink) 22%, var(--fx-const-paper));
  border-radius: var(--radius-sm);
  padding: 40px 16px 14px 10px;
  background: color-mix(in srgb, var(--fx-const-ink) 3%, var(--fx-const-paper));
  color: var(--fx-const-ink);
}

.umo-dt-theme
  .umo-node-toc
  :is(
    .umo-node-toc-head,
    .umo-node-toc-body,
    .umo-node-toc-item,
    .umo-node-toc-empty
  ) {
  background: transparent;
  color: var(--fx-const-ink);
}

.umo-dt-theme .umo-status-bar {
  height: auto;
  min-height: 30px;
  flex-shrink: 0;
  flex-wrap: wrap;
  row-gap: 4px;
}

.umo-dt-theme .umo-status-bar-left,
.umo-dt-theme .umo-status-bar-right {
  min-width: 0;
  max-width: 100%;
  flex-wrap: wrap;
}

/* 隐藏第三方编辑器品牌水印与内置多语言切换入口。 */
.umo-dt-theme .umo-status-bar-button:has(.umo-icon-copyright),
.umo-dt-theme .umo-lang-button {
  display: none;
}
</style>

<style lang="scss">
.umo-dt-theme .report-data-node {
  display: inline-block;
  max-width: 100%;
  padding: 0.05em 0.45em;
  margin: 0 0.1em;
  border: 1px solid var(--accent-primary);
  border-radius: var(--radius-sm);
  background: color-mix(
    in srgb,
    var(--accent-primary) 12%,
    var(--fx-const-paper)
  );
  color: var(--fx-const-ink);
  font-family: var(--report-body-font);
  font-size: 1em;
  line-height: 1.35;
  vertical-align: baseline;
  cursor: pointer;
  white-space: normal;
  overflow-wrap: break-word;
  &[data-report-node='condText'] {
    border-style: dashed;
  }
  &.report-data-block {
    display: block;
    width: 100%;
    padding: 8pt 10pt;
    margin: 8pt 0;
    border: 1px dashed var(--border-strong);
    border-left: 3px solid var(--accent-primary);
    background: var(--fx-const-paper);
    color: var(--fx-const-ink);
  }
  &.report-data-node--value {
    color: inherit;
    font-family: inherit;
    font-size: inherit;
    background: transparent;
  }
  &.report-data-node--empty {
    color: var(--text-secondary);
    font-size: 0.85em;
    border-style: dotted;
    background: transparent;
  }
  &.report-data-node--value:not(.report-data-block) {
    padding: 0;
    margin: 0;
    border: 0;
    border-bottom: 1px dotted var(--accent-primary);
    border-radius: 0;
  }
  &.report-data-block.report-data-node--value {
    padding: 0;
    border: 0;
    border-radius: 0;
    background: transparent;
  }
  &:hover,
  &:focus-visible,
  &.ProseMirror-selectednode {
    outline: 2px solid var(--accent-primary);
    outline-offset: 2px;
  }
  &:not(.report-data-node--value):not(.report-data-block):is(
      :hover,
      :focus-visible,
      .ProseMirror-selectednode
    ) {
    background: var(--surface-raised);
  }
}

.umo-dt-theme .report-node-caption {
  font-size: 10.5pt;
  font-weight: 700;
  line-height: 1.4;
  margin-bottom: 6pt;
  color: var(--fx-const-ink);
  &:empty {
    display: none;
  }
}

.umo-dt-theme .report-skeleton-meta {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 6pt;
  margin-bottom: 6pt;
  font-family: var(--font-sans);
  font-size: 8.5pt;
  line-height: 1.4;
}

.umo-dt-theme .report-skeleton-badge {
  font-weight: 600;
  color: var(--accent-primary);
}

.umo-dt-theme .report-skeleton-hint {
  color: var(--text-secondary);
}

.umo-dt-theme .report-node-warning {
  margin-top: 5pt;
  padding: 4pt 6pt;
  border-radius: var(--radius-sm);
  border: 1px solid var(--state-warning);
  color: var(--state-warning);
  font-family: var(--font-sans);
  font-size: 8.5pt;
  line-height: 1.4;
}

.umo-dt-theme .report-paper-table {
  width: 100%;
  border-collapse: collapse;
  table-layout: fixed;
  font-size: 10.5pt;
  line-height: 15pt;
  th,
  td {
    padding: 2pt 5pt;
    border: 0.5pt solid var(--report-table-border);
    vertical-align: middle;
    overflow-wrap: break-word;
    word-break: normal;
  }
  th {
    background: var(--report-table-head);
    font-weight: 700;
    text-align: center;
  }
  tbody tr:nth-child(even) td {
    background: var(--report-table-zebra);
  }
  td.is-number {
    text-align: right;
  }
  &.is-compact {
    font-size: 9pt;
    line-height: 13pt;
    th,
    td {
      padding: 1.5pt 3pt;
    }
  }
  &.is-ultra-compact {
    font-size: 8pt;
    line-height: 11.5pt;
    th,
    td {
      padding: 1pt 2pt;
    }
  }
  &.report-paper-table--skeleton tbody td {
    color: var(--text-secondary);
    font-style: italic;
  }
  .report-skeleton-summary-row td {
    font-weight: 600;
    font-style: normal;
  }
}

.umo-dt-theme .report-chart-skeleton {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  min-height: 7.78cm;
  padding: 8pt 10pt;
  border: 1px solid var(--report-table-border);
  border-radius: var(--radius-sm);
  background: var(--fx-const-paper);
}

.umo-dt-theme .report-chart-skeleton-visual {
  display: flex;
  align-items: flex-end;
  justify-content: space-around;
  gap: 8pt;
  height: 4.5cm;
  padding: 12pt 16pt 4pt;
  border-left: 1px solid var(--report-table-border);
  border-bottom: 1px solid var(--report-table-border);
}

.umo-dt-theme .report-chart-bar {
  flex: 1 1 0;
  max-width: 28pt;
  border-radius: var(--radius-sm) var(--radius-sm) 0 0;
  background: var(--report-table-head);
  border: 1px solid var(--report-table-border);
  &.bar-1 {
    height: 42%;
  }
  &.bar-2 {
    height: 68%;
  }
  &.bar-3 {
    height: 55%;
  }
  &.bar-4 {
    height: 84%;
  }
  &.bar-5 {
    height: 62%;
  }
  &.bar-6 {
    height: 76%;
  }
}

.umo-dt-theme .report-skeleton-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 4pt;
  margin-top: 6pt;
  font-family: var(--font-sans);
  font-size: 8.5pt;
}

.umo-dt-theme .report-skeleton-chip {
  padding: 1pt 6pt;
  border-radius: var(--radius-sm);
  background: var(--report-table-head);
  color: var(--fx-const-ink);
}
</style>
