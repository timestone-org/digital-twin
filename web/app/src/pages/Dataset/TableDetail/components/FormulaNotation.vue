<script setup lang="ts">
/** @fileoverview 台账列公式排版预览组件，结合原始表达式展示校验后的公式结构。 */
import type { VariablePrinter } from '@/features/dataset-formula/ledgerLatex'
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import { notationLatex } from '../scripts/notationLatex'
const props = defineProps<{ node: unknown; source?: string | undefined }>()
/**
 * 将公式记号节点渲染为排版表达式。
 * @param variable 变量节点格式化函数
 */
const renderNotation = (variable: VariablePrinter) =>
  notationLatex(props.node, variable)
</script>

<template>
  <FormulaDisplay
    :source="source ?? ''"
    :render-notation="renderNotation"
    preview
  />
</template>
