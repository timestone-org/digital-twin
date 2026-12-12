<script setup lang="ts">
/** @fileoverview 台账列校验后的公式，与未展开的原始表达式一起核对。 */
import type { VariablePrinter } from '@/features/dataset-formula/ledgerLatex'
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import { notationLatex } from '../scripts/notationLatex'
const props = defineProps<{ node: unknown; source?: string | undefined }>()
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
