<script setup lang="ts">
/**
 * @fileoverview 检索试验台：输一句话，看这个库召回什么。
 *
 * ⚠ `note` 必须显示出来：「这套部署没接嵌入档，本次只走了关键词那一路」这句话
 * 不显示的话，用户会把一次退化的召回当成「库里就这些」。
 * ⚠ 接没接重排也摆出来（ADR-0042）：没接时召回按融合名次给出，而「质量跟
 * 别处不一样」是查不动的——除非有人先说过这一路在哪一档上。
 */
import {
  DtButton,
  DtCard,
  DtEmpty,
  DtHelpTip,
  DtIcon,
  DtInput,
  DtNotice,
  DtTag,
} from '@dt/ui'

import type {
  KnowledgeRerankLane,
  KnowledgeSearchResult,
} from '@/api/knowledge'
import KnowledgeMascot from '@/features/knowledge/components/KnowledgeMascot.vue'
import KnowledgeHitCard from './KnowledgeHitCard.vue'

const props = defineProps<{
  query: string
  /** 上一次真正发出去的那句；高亮按它算，不按输入框里正在改的那句。 */
  searched: string
  result: KnowledgeSearchResult | null
  isSearching: boolean
  /** 重排那一路此刻接没接；目录还没拉到时是 null。 */
  rerank: KnowledgeRerankLane | null
}>()

const emit = defineEmits<{
  'update:query': [value: string]
  search: []
}>()
</script>

<template>
  <DtCard
    icon="search"
    title="检索测试"
    subtitle="验证当前知识库的检索结果和排序"
    class="flex min-h-0 flex-col"
  >
    <div class="flex min-h-0 flex-1 flex-col gap-3">
      <div class="flex gap-2">
        <DtInput
          class="min-w-0 flex-1"
          :model-value="props.query"
          type="search"
          size="sm"
          placeholder="输入问题或关键词"
          aria-label="检索问题或关键词"
          @update:model-value="emit('update:query', $event)"
          @enter="emit('search')"
        >
          <template #leading>
            <DtIcon name="search" :size="14" />
          </template>
        </DtInput>
        <DtButton
          size="sm"
          :loading="props.isSearching"
          :disabled="props.query.trim() === ''"
          @click="emit('search')"
        >
          检索
        </DtButton>
      </div>

      <p v-if="props.rerank !== null" class="rerank-lane">
        <DtTag size="sm" :intent="props.rerank.isEnabled ? 'info' : 'neutral'">
          {{ props.rerank.isEnabled ? '已启用重排' : '未启用重排' }}
        </DtTag>
        <DtHelpTip
          label="重排说明"
          text="重排模型根据问题与候选片段的相关性重新排序。未启用时，按检索阶段的排序展示结果。"
        />
        <span class="min-w-0 flex-1 truncate">
          {{
            props.rerank.isEnabled ? props.rerank.model : props.rerank.reason
          }}
        </span>
      </p>

      <DtNotice
        v-if="props.result !== null && props.result.note !== ''"
        intent="warning"
        icon="alert-triangle"
      >
        {{ props.result.note }}
      </DtNotice>

      <!-- 下限一截：叠放时它会被压到零高，结果明明回来了却一条都看不见 -->
      <div class="relative min-h-40 flex-1">
        <div class="absolute inset-0 overflow-y-auto">
          <div
            v-if="props.isSearching"
            class="knowledge-search-state"
            role="status"
          >
            <KnowledgeMascot scene="search" active />
            <p>正在查找相关资料…</p>
            <span>正在检索当前知识库中的相关片段</span>
          </div>
          <div v-else-if="props.result === null" class="knowledge-search-state">
            <KnowledgeMascot scene="search" />
            <p>请输入检索内容</p>
            <span>可按设备名称、操作问题或规程关键词检索。</span>
          </div>
          <div
            v-else-if="props.result.hits.length === 0"
            class="knowledge-search-state"
          >
            <KnowledgeMascot scene="search" />
            <DtEmpty
              size="inline"
              title="当前知识库未找到匹配内容"
              hint="请调整检索词，或确认相关文档已上传且状态为「已就绪」。"
            />
          </div>
          <ol
            v-else-if="props.result !== null"
            class="m-0 flex list-none flex-col gap-2 p-0"
          >
            <KnowledgeHitCard
              v-for="(hit, index) in props.result.hits"
              :key="hit.chunkId"
              :hit="hit"
              :ordinal="index + 1"
              :query="props.searched"
            />
          </ol>
        </div>
      </div>
    </div>
  </DtCard>
</template>

<style scoped lang="scss">
.knowledge-search-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  min-height: 100%;
  padding: 1rem;
  text-align: center;
  :deep(.knowledge-mascot) {
    width: 9rem;
  }
  p {
    margin: 0.5rem 0;
    color: var(--text-primary);
    font-size: 0.875rem;
  }
  span {
    color: var(--text-secondary);
    font-size: 0.75rem;
    line-height: 1.7;
  }
  :deep(.dt-empty--inline) {
    flex-direction: column;
  }
}

.rerank-lane {
  display: flex;
  gap: 0.375rem;
  align-items: center;
  margin: 0;
  color: var(--text-secondary);
  font-size: 0.75rem;
}
</style>
