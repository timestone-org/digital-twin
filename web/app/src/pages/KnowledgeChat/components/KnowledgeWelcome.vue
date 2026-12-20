<script setup lang="ts">
/** @fileoverview 知识库对话的吉祥物欢迎与快捷提问入口。 */
import { DtButton, DtIcon } from '@dt/ui'
import KnowledgeMascot from '@/features/knowledge/components/KnowledgeMascot.vue'

defineProps<{ starters: readonly string[] }>()
defineEmits<{ starter: [text: string] }>()
</script>

<template>
  <section class="knowledge-welcome" aria-label="知识探索">
    <div class="knowledge-welcome__hero">
      <KnowledgeMascot />
      <div class="knowledge-welcome__intro">
        <p class="knowledge-welcome__eyebrow">
          <DtIcon name="sparkles" :size="12" />
          <span>让知识触手可及</span>
        </p>
        <h2>带上好奇心，一起找答案</h2>
        <p class="knowledge-welcome__hint">
          可检索知识库资料、查询实时与历史点位、开展数据分析并绘制流程图。
        </p>
      </div>
    </div>
    <div class="knowledge-welcome__starters">
      <DtButton
        v-for="one in starters"
        :key="one"
        variant="ghost"
        class="knowledge-welcome__starter"
        @click="$emit('starter', one)"
      >
        <template #leading>
          <span class="knowledge-welcome__lead" aria-hidden="true">
            <DtIcon name="search" :size="15" />
          </span>
        </template>
        <span>{{ one }}</span>
        <template #trailing>
          <DtIcon name="arrow-right" :size="14" class="knowledge-welcome__go" />
        </template>
      </DtButton>
    </div>
    <ul class="knowledge-welcome__caps" aria-label="支持能力">
      <li>
        <DtIcon name="sparkles" :size="12" />
        <span>知识检索与溯源</span>
      </li>
      <li>
        <DtIcon name="activity" :size="12" />
        <span>实时与历史点位</span>
      </li>
      <li>
        <DtIcon name="chart-mixed" :size="12" />
        <span>数据分析与图表</span>
      </li>
      <li>
        <DtIcon name="workflow" :size="12" />
        <span>流程图自动绘制</span>
      </li>
    </ul>
  </section>
</template>

<style scoped lang="scss">
.knowledge-welcome {
  display: flex;
  flex-direction: column;
  align-items: center;
  padding: clamp(0.75rem, 3vh, 2.25rem) 0.5rem 1.5rem;
  text-align: center;

  h2 {
    margin: 0.625rem 0 0;
    color: var(--text-title);
    font-family: var(--font-display);
    font-size: clamp(1.25rem, 2vw, 1.75rem);
    font-weight: 650;
    letter-spacing: 0.03em;
  }

  &__hero {
    display: flex;
    flex-direction: column;
    align-items: center;
    width: min(100%, 40rem);
  }

  &__intro {
    display: flex;
    flex-direction: column;
    align-items: center;
    min-width: 0;
  }

  &__eyebrow {
    display: inline-flex;
    align-items: center;
    gap: 0.375rem;
    margin: 0;
    padding: 0.1875rem 0.75rem;
    border: 1px solid rgba(var(--accent-primary-rgb), 0.28);
    border-radius: var(--radius-pill);
    background: rgba(var(--accent-primary-rgb), 0.08);
    color: var(--accent-on-surface);
    font-size: var(--font-size-caption);
    font-weight: 500;
    letter-spacing: 0.12em;
  }

  &__hint {
    margin: 0.625rem 0 1.5rem;
    color: var(--text-secondary);
    font-size: var(--font-size-body);
    line-height: 1.7;
  }

  &__starters {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 0.75rem;
    width: min(100%, 40rem);
  }

  &__starter {
    height: auto;
    min-height: 3.75rem;
    padding: 0.875rem 1rem;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-lg);
    background: var(--surface-panel);
    text-align: left;
    white-space: normal;
    box-shadow: inset 0 1px 0 var(--fx-sheen);
    transition:
      transform 0.18s ease,
      border-color 0.18s ease,
      background 0.18s ease,
      box-shadow 0.18s ease;
  }

  &__starter:hover {
    border-color: var(--border-hover);
    background: var(--surface-raised);
    box-shadow:
      inset 0 1px 0 var(--fx-sheen),
      0 10px 24px -16px rgba(var(--accent-primary-rgb), 0.45);
    transform: translateY(-2px);
  }

  &__lead {
    display: grid;
    place-items: center;
    width: 1.875rem;
    height: 1.875rem;
    flex-shrink: 0;
    border-radius: var(--radius-md);
    background: rgba(var(--accent-primary-rgb), 0.12);
    color: var(--accent-on-surface);
  }

  &__go {
    color: var(--text-disabled);
    transition:
      transform 0.18s ease,
      color 0.18s ease;
  }

  &__starter:hover &__go {
    color: var(--accent-on-surface);
    transform: translateX(2px);
  }

  &__starter :deep(.dt-btn__label) {
    white-space: normal;
    text-align: left;
    flex: 1;
    min-width: 0;
    overflow-wrap: anywhere;
  }

  &__caps {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 0.5rem;
    margin: 1.5rem 0 0;
    padding: 0;
    list-style: none;

    li {
      display: inline-flex;
      align-items: center;
      gap: 0.3125rem;
      padding: 0.1875rem 0.625rem;
      border: 1px solid var(--border-subtle);
      border-radius: var(--radius-pill);
      background: var(--surface-sunken);
      color: var(--text-secondary);
      font-size: var(--font-size-caption);
    }

    li :deep(svg) {
      color: var(--accent-on-surface);
    }
  }
}

@media (min-width: 641px) and (max-height: 800px) {
  .knowledge-welcome {
    padding-block: 0.5rem;
  }

  .knowledge-welcome__hero {
    flex-direction: row;
    align-items: center;
    gap: 1rem;
    margin-bottom: 0.75rem;
    text-align: left;
  }

  .knowledge-welcome__intro {
    align-items: flex-start;
  }

  .knowledge-welcome :deep(.knowledge-mascot) {
    width: 5.5rem;
    flex-shrink: 0;
  }

  .knowledge-welcome__hint {
    margin: 0.25rem 0 0;
    line-height: 1.5;
  }

  .knowledge-welcome__starters {
    gap: 0.5rem;
  }

  .knowledge-welcome__starter {
    min-height: 3rem;
    padding: 0.625rem 0.875rem;
  }

  .knowledge-welcome__caps {
    margin-top: 0.75rem;
  }
}

@media (max-width: 640px) {
  .knowledge-welcome__starters {
    grid-template-columns: 1fr;
  }

  .knowledge-welcome :deep(.knowledge-mascot) {
    width: 10rem;
  }
}

@media (prefers-reduced-motion: reduce) {
  .knowledge-welcome__starter,
  .knowledge-welcome__go {
    transition: none;
  }

  .knowledge-welcome__starter:hover,
  .knowledge-welcome__starter:hover .knowledge-welcome__go {
    transform: none;
  }
}
</style>
