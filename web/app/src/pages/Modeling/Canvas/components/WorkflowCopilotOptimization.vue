<script setup lang="ts">
/** @fileoverview 在工作流对话旁运行、读取结果和发起下一轮分析。 */
import { DtButton, DtNotice, DtTag } from '@dt/ui'

import type { WorkflowCopilotOptimizationView } from '../scripts/workflowCopilotView'
import WorkflowCopilotRunComparison from './WorkflowCopilotRunComparison.vue'
import WorkflowCopilotRunSteps from './WorkflowCopilotRunSteps.vue'

defineProps<{ view: WorkflowCopilotOptimizationView }>()

const emit = defineEmits<{
  'run-workflow': []
  'cancel-run': []
  'set-baseline': []
  'restore-baseline': []
  'select-metric': [id: string]
  'retry-results': []
  'analyze-run': []
  'select-step': [id: string]
}>()
</script>

<template>
  <aside class="copilot-optimization" aria-label="运行与结果">
    <header class="copilot-optimization__controls">
      <div class="copilot-optimization__actions">
        <DtButton
          v-if="!view.isRunning"
          size="sm"
          icon="play"
          :disabled="Boolean(view.runBlockReason)"
          @click="emit('run-workflow')"
        >
          运行并分析
        </DtButton>
        <DtButton
          v-else-if="view.canCancelRun"
          size="sm"
          icon="square"
          variant="outline"
          intent="neutral"
          @click="emit('cancel-run')"
        >
          取消运行
        </DtButton>
        <DtTag v-else intent="info">正在运行</DtTag>
        <DtButton
          v-if="view.run"
          size="sm"
          variant="outline"
          intent="neutral"
          :disabled="
            view.isRunning ||
            view.isLoadingResults ||
            Boolean(view.analyzeBlockReason)
          "
          @click="emit('analyze-run')"
        >
          基于结果优化
        </DtButton>
      </div>
      <p v-if="view.runBlockReason && !view.isRunning" role="status">
        {{ view.runBlockReason }}
      </p>
      <p v-else-if="view.analyzeBlockReason && !view.isRunning" role="status">
        {{ view.analyzeBlockReason }}
      </p>
      <p v-else-if="!view.isRunning">
        保存当前画布后开始运行。发布模型需另行确认。
      </p>
    </header>

    <div class="copilot-optimization__body" :aria-busy="view.isLoadingResults">
      <div v-if="view.run" class="copilot-optimization__run">
        <div class="copilot-optimization__run-label">
          <strong>{{ view.run.label }}</strong>
          <DtTag :intent="view.run.tone">{{ view.run.status }}</DtTag>
        </div>
        <p v-if="view.run.detail">{{ view.run.detail }}</p>
      </div>
      <p
        v-if="view.isLoadingResults"
        class="copilot-optimization__hint"
        role="status"
      >
        正在读取各算子的结果…
      </p>
      <div v-if="view.error" class="copilot-optimization__failure">
        <DtNotice intent="warning">{{ view.error }}</DtNotice>
        <DtButton
          size="xs"
          variant="outline"
          intent="neutral"
          :disabled="view.isLoadingResults"
          @click="emit('retry-results')"
        >
          重新读取结果
        </DtButton>
      </div>
      <p
        v-if="
          !view.run && !view.isRunning && !view.isLoadingResults && !view.error
        "
        class="copilot-optimization__hint"
      >
        首次运行后，可查看各算子的状态、指标或失败原因，并为下一轮设置基准。
      </p>
      <WorkflowCopilotRunComparison
        :view="view"
        @set-baseline="emit('set-baseline')"
        @restore-baseline="emit('restore-baseline')"
        @select-metric="emit('select-metric', $event)"
      />
      <WorkflowCopilotRunSteps
        v-if="view.run"
        :key="view.run.label"
        :steps="view.run.steps"
        @select-step="emit('select-step', $event)"
      />
    </div>
  </aside>
</template>

<style scoped lang="scss">
.copilot-optimization {
  display: grid;
  min-width: 0;
  min-height: 0;
  grid-template-rows: auto minmax(0, 1fr);
  overflow: hidden;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-lg);
  background: var(--surface-panel);
  overflow-wrap: anywhere;
}

.copilot-optimization__controls {
  display: grid;
  gap: 0.375rem;
  padding: 0.75rem;
  border-bottom: 1px solid var(--border-subtle);
}

.copilot-optimization__controls p,
.copilot-optimization__run p,
.copilot-optimization__hint {
  margin: 0;
  color: var(--text-secondary);
  font-size: var(--font-size-compact);
}

.copilot-optimization__actions,
.copilot-optimization__run-label {
  display: flex;
  min-width: 0;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.375rem 0.5rem;
}

.copilot-optimization__run-label {
  justify-content: space-between;
  color: var(--text-title);
}

.copilot-optimization__run {
  display: grid;
  gap: 0.25rem;
}

.copilot-optimization__body {
  display: grid;
  min-height: 0;
  align-content: start;
  gap: 0.625rem;
  overflow-y: auto;
  overscroll-behavior: contain;
  padding: 0.75rem;
}

.copilot-optimization__failure {
  display: grid;
  justify-items: start;
  gap: 0.375rem;
}
</style>
