<script setup lang="ts">
/** @fileoverview 建模算子卡片与具名端口，分别展示已配置的参数和本次运行的事实。 */
import type { ModelingGraphNode, ModelingOperator } from '@dt/contracts'
import { DtButton, DtIcon, DtModal, DtTag } from '@dt/ui'
import { computed, ref } from 'vue'
import { copyText } from '@/utils/clipboard'

import { cardConfigOf } from '../scripts/nodeCardConfig'
import { cardResultsOf } from '../scripts/nodeCardResults'
import { cardSizeOf, WIDE_CARD_SIZE } from '../scripts/nodeCardSize'
import { percentText } from '../scripts/numbers'
import type { NodeRuntime, NodeRunState } from '../scripts/nodeState'
import { STATE_INTENTS, STATE_LABELS } from '../scripts/nodeState'
import NodeCardPorts from './NodeCardPorts.vue'
import NodeCardFacts from './NodeCardFacts.vue'

const props = defineProps<{
  node: ModelingGraphNode
  spec: ModelingOperator | undefined
  runtime: NodeRuntime
  isSelected: boolean
  isReadonly: boolean
  openPorts: ReadonlySet<string> | null
  targetHint?: string | undefined
  isStale?: boolean
  inputLabels?: Readonly<Record<string, string>> | undefined
}>()

const emit = defineEmits<{
  openConfig: []
  openResult: []
  observe: [port: string]
}>()
const title = computed(
  () => props.node.alias || props.spec?.name || props.node.operator,
)
const state = computed(() => props.runtime.state)
const settings = computed(() => cardConfigOf(props.node, props.spec))
const results = computed(() =>
  cardResultsOf(
    props.isStale ? undefined : props.runtime.detail,
    props.node.config,
  ),
)
const isWide = computed(() => cardSizeOf(props.spec) === WIDE_CARD_SIZE)
const target = computed(() => {
  if (props.isStale || !props.runtime.detail) return props.targetHint ?? ''
  const model = props.runtime.detail.preview['model']
  if (typeof model !== 'object' || !model || !('target_key' in model)) return ''
  return typeof model.target_key === 'string' ? model.target_key : ''
})
const isErrorOpen = ref(false)
const isErrorCopied = ref(false)
/** 复制当前节点的错误信息。 */
async function copyError(): Promise<void> {
  if (!props.runtime.errorText) return
  isErrorCopied.value = await copyText(props.runtime.errorText)
}
const stateIcon: Record<NodeRunState, string> = {
  idle: 'more-horizontal',
  running: 'activity',
  succeeded: 'check',
  failed: 'alert-circle',
  skipped: 'minus',
}
</script>

<template>
  <article
    class="dt-ml-node"
    :class="[
      `dt-ml-node--${state}`,
      `dt-ml-node--${spec?.category ?? 'unknown'}`,
      {
        'dt-ml-node--wide': isWide,
        'dt-ml-node--selected': isSelected,
      },
    ]"
    @dblclick="emit('openConfig')"
  >
    <header class="dt-ml-node__head">
      <span class="dt-ml-node__icon"
        ><DtIcon :name="spec?.icon ?? 'workflow'" :size="16"
      /></span>
      <div class="dt-ml-node__heading">
        <strong class="dt-ml-node__title" :title="title">{{ title }}</strong>
        <span
          v-if="node.alias && spec?.name && spec.name !== title"
          class="dt-ml-node__family"
          v-text="spec.name"
        />
      </div>
      <DtTag :intent="STATE_INTENTS[state]" size="sm"
        ><DtIcon :name="stateIcon[state]" :size="11" />
        <span>{{ STATE_LABELS[state] }}</span>
      </DtTag>
    </header>
    <NodeCardFacts v-if="settings.length" mode="settings" :facts="settings" />
    <div v-if="target" class="dt-ml-node__target" :title="target">
      目标 · {{ target }}
    </div>
    <div v-if="isStale" class="dt-ml-node__notice">
      计算配置已变更，重新训练以更新结果
    </div>
    <p
      v-if="runtime.errorText"
      class="dt-ml-node__error"
      :title="runtime.errorText"
    >
      {{ runtime.errorText }}
    </p>
    <div
      v-else-if="!isStale && (results.facts.length || runtime.detail)"
      class="dt-ml-node__result"
    >
      <div
        v-if="results.trainShare !== null"
        class="dt-ml-node__ratio"
        role="img"
        :aria-label="`训练占 ${percentText(results.trainShare * 100)}，测试占 ${percentText((1 - results.trainShare) * 100)}`"
      >
        <i :style="{ width: `${results.trainShare * 100}%` }" />
      </div>
      <NodeCardFacts
        v-if="results.facts.length"
        mode="facts"
        :facts="results.facts"
      />
      <span v-else class="dt-ml-node__family">{{
        runtime.detail?.is_preview_truncated
          ? '摘要已裁剪'
          : '未记录可展示的摘要'
      }}</span>
      <span
        v-if="results.note"
        class="dt-ml-node__notice"
        :title="results.note"
        v-text="results.note"
      />
    </div>
    <p v-else-if="!isStale && runtime.headline" class="dt-ml-node__headline">
      {{ runtime.headline }}
    </p>
    <NodeCardPorts
      :node-id="node.id"
      :spec="spec"
      :open-ports="openPorts"
      :is-readonly="isReadonly"
      :is-selected="isSelected"
      :input-labels="inputLabels"
      @observe="emit('observe', $event)"
    />
    <footer class="dt-ml-node__actions">
      <DtButton
        variant="ghost"
        size="xs"
        class="dt-ml-node__action"
        @pointerdown.stop
        @dblclick.stop
        @click="emit('openConfig')"
        ><span>参数</span>
      </DtButton>
      <DtButton
        v-if="runtime.errorText"
        variant="ghost"
        size="xs"
        intent="danger"
        class="dt-ml-node__action"
        aria-label="查看完整错误信息"
        @pointerdown.stop
        @dblclick.stop
        @click="
          () => {
            isErrorCopied = false
            isErrorOpen = true
          }
        "
        ><span>报错</span>
      </DtButton>
      <DtButton
        v-if="runtime.hasResult"
        variant="ghost"
        size="xs"
        class="dt-ml-node__action"
        @pointerdown.stop
        @dblclick.stop
        @click="emit('openResult')"
        ><span>{{ isStale ? '上次结果' : '结果' }}</span>
      </DtButton>
    </footer>
    <DtModal
      v-if="runtime.errorText"
      v-model="isErrorOpen"
      :title="`${title} · 执行失败详情`"
      width="min(42rem, 92vw)"
    >
      <pre
        class="dt-ml-node__error-full"
      ><code>{{ runtime.errorText }}</code></pre>
      <template #footer>
        <DtButton
          size="sm"
          variant="soft"
          aria-label="复制错误信息"
          @click="void copyError()"
        >
          {{ isErrorCopied ? '已复制' : '复制错误' }}
        </DtButton>
        <DtButton size="sm" variant="ghost" @click="isErrorOpen = false">
          关闭
        </DtButton>
      </template>
    </DtModal>
  </article>
</template>

<style scoped lang="scss">
.dt-ml-node {
  --ml-node-accent: var(--accent-on-surface);
  position: relative;
  box-sizing: border-box;
  width: 16rem;
  border: 1px solid var(--border-strong);
  border-radius: var(--radius-lg);
  background: var(--surface-base);
  box-shadow: 0 3px 12px rgba(var(--neutral-fg-rgb), 0.08);
  color: var(--text-primary);
  &--wide {
    width: 18rem;
  }
  &--source {
    --ml-node-accent: var(--state-success);
  }
  &--evaluate,
  &--postprocess {
    --ml-node-accent: var(--state-warning);
  }
  &--selected {
    outline: 2px solid var(--accent-primary);
    outline-offset: 3px;
  }
  &--failed {
    border-color: var(--state-danger);
  }
  &--running {
    border-color: var(--state-info);
  }
  &__head {
    display: flex;
    align-items: center;
    gap: 0.45rem;
    padding: 0.6rem 0.75rem 0.45rem;
  }
  &__icon {
    display: grid;
    place-items: center;
    flex: none;
    width: 1.7rem;
    height: 1.7rem;
    border-radius: var(--radius-sm);
    background: var(--surface-raised);
    color: var(--ml-node-accent);
  }
  &__heading {
    display: grid;
    flex: 1;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
  }
  &__title,
  &__family,
  &__notice,
  &__error,
  &__headline,
  &__target {
    min-width: 0;
    max-width: 100%;
    overflow-wrap: anywhere;
    white-space: normal;
  }
  &__title {
    font-size: var(--ctl-fs-sm);
    line-height: 1.35;
  }
  &__family,
  &__notice,
  &__error,
  &__headline {
    display: block;
    font-size: var(--ctl-hint-fs-sm);
    line-height: 1.4;
  }
  &__family {
    color: var(--text-secondary);
  }
  &__notice {
    color: var(--state-warning-on-surface);
  }
  &__error {
    color: var(--state-danger-on-surface);
  }
  &__error,
  > .dt-ml-node__notice,
  &__headline {
    margin: 0;
    padding: 0.25rem 0.75rem;
  }
  &__target {
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
    padding: 0 0.75rem 0.3rem;
  }
  &__result {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    gap: 0.2rem;
    padding: 0.4rem 0.75rem;
    background: var(--surface-raised);
  }
  &__ratio {
    overflow: hidden;
    height: 0.3rem;
    border-radius: var(--radius-pill);
    background: var(--state-idle);
  }
  &__ratio i {
    display: block;
    height: 100%;
    background: var(--accent-primary);
  }
  &__actions {
    display: flex;
    gap: 0.4rem;
    justify-content: flex-end;
    padding: 0.1rem 0.55rem;
  }
  &__error-full {
    margin: 0;
    padding: 0.75rem;
    max-height: 22rem;
    overflow: auto;
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
    color: var(--state-danger-on-surface);
    font-family: var(--font-mono);
    font-size: var(--ctl-hint-fs-md);
    white-space: pre-wrap;
    overflow-wrap: anywhere;
  }
}
</style>
