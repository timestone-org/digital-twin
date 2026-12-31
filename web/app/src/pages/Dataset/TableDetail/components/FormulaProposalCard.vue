<script setup lang="ts">
/** @fileoverview 助手公式提议卡片，展示建议公式并供用户选择填入编辑器或忽略。 */
import FormulaDisplay from '@/features/dataset-formula/FormulaDisplay.vue'
import { DtButton, DtTag } from '@dt/ui'

import type { FormulaProposal } from '../scripts/aiSurface'

defineProps<{ proposal: FormulaProposal }>()

const emit = defineEmits<{ adopt: []; dismiss: [] }>()
</script>

<template>
  <div class="proposal">
    <div class="proposal__head">
      <span class="proposal__title">助手的公式提议</span>
      <DtTag :intent="proposal.isExisting ? 'info' : 'warning'" size="sm">
        {{ proposal.isExisting ? '改现有列' : '新建一列' }}
      </DtTag>
    </div>
    <p class="proposal__column">{{ proposal.columnKey }}</p>
    <FormulaDisplay :source="proposal.formula" preview />
    <p class="proposal__reading">{{ proposal.reading }}</p>
    <div class="proposal__actions">
      <DtButton variant="ghost" size="sm" @click="emit('dismiss')">
        不用
      </DtButton>
      <DtButton variant="solid" size="sm" @click="emit('adopt')">
        填进编辑器
      </DtButton>
    </div>
  </div>
</template>

<style scoped lang="scss">
.proposal {
  position: fixed;
  right: 1rem;
  bottom: 4rem;
  z-index: var(--z-assistant);
  display: flex;
  flex-direction: column;
  gap: 8px;
  width: min(26rem, calc(100vw - 2rem));
  padding: 12px;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--surface-raised);
  box-shadow: var(--fx-shadow-menu);
}

.proposal__head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.proposal__title {
  font-weight: 600;
  color: var(--text-primary);
}

.proposal__column {
  color: var(--text-secondary);
  font-size: 0.8125rem;
}

.proposal__reading {
  color: var(--text-secondary);
  font-size: 0.8125rem;
}

.proposal__actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
</style>
