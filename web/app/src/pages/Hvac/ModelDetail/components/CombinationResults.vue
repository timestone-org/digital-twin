<script setup lang="ts">
/** @fileoverview 同一房间各开机组合的达标时间、推荐顺序与试算状态。 */
import { PERMISSION_CODES, type AcModel } from '@dt/contracts'
import { DtButton, DtNotice, DtSpinner, DtTag } from '@dt/ui'
import PermGuard from '@/components/PermGuard.vue'
import type { useLiveTest } from '../scripts/useLiveTest'
import StartupSchedule from './StartupSchedule.vue'
import ComparisonRange from './ComparisonRange.vue'
import RecommendEntryCard from './RecommendEntryCard.vue'

defineProps<{
  model: AcModel | null
  live: ReturnType<typeof useLiveTest>
}>()
const emit = defineEmits<{ retrain: [] }>()
</script>
<template>
  <section class="flex flex-col gap-2">
    <header class="flex flex-wrap items-center justify-between gap-2">
      <h3
        class="m-0 flex items-center gap-2 text-sm font-semibold text-text-primary"
      >
        组合建议
        <DtTag v-if="live.resultEdited.value" size="sm" intent="warning">
          已手动调整
        </DtTag>
      </h3>

      <ComparisonRange
        v-if="live.units.value.length > 1"
        :serials="live.units.value.map((unit) => unit.serial)"
        :active="live.comparisonUnits.value"
        :busy="live.recommending.value"
        @compare="live.compare"
      />
    </header>
    <p
      v-if="live.recommending.value"
      class="flex items-center gap-2 text-xs text-text-secondary"
    >
      <DtSpinner :size="14" />
      正在按本次工况比较开机组合…
    </p>

    <!-- E4：工件里没有这些机组；E5：其它推荐失败 -->
    <DtNotice v-else-if="live.recommendProblem.value" intent="danger">
      {{
        live.recommendProblem.value.kind === 'unknownUnits'
          ? '当前模型版本未包含所选空调，可能是训练完成后新增的空调。请核对比较范围，或重新训练后再试。'
          : live.recommendProblem.value.message
      }}
      <PermGuard
        v-if="live.recommendProblem.value.kind === 'unknownUnits'"
        :codes="[PERMISSION_CODES.acManage]"
      >
        <DtButton
          class="ml-2"
          variant="ghost"
          size="sm"
          @click="emit('retrain')"
        >
          去重训
        </DtButton>
      </PermGuard>
      <DtButton
        v-else
        class="ml-2"
        variant="ghost"
        size="sm"
        @click="live.recommend()"
      >
        重试推荐
      </DtButton>
    </DtNotice>

    <template v-else-if="live.result.value">
      <DtNotice v-if="live.canRecompute.value" intent="warning"
        >条件已更改，当前结果来自上一次试算。</DtNotice
      >
      <p class="m-0 text-xs text-text-secondary">
        已算
        {{ live.result.value.items.length }}
        个组合。推荐在服务组合中先比预计用时，再比区间上限，仍并列时优先少开机组。
      </p>
      <div
        class="grid max-h-[40vh] gap-3 overflow-y-auto py-1"
        :class="{ 'sm:grid-cols-2': live.result.value.items.length > 1 }"
        tabindex="0"
        role="region"
        aria-label="组合达标时间对比"
      >
        <RecommendEntryCard
          v-for="entry in live.result.value.items"
          :key="entry.set_key"
          :entry="entry"
          :hot-coverage="model?.metrics?.by_set[entry.set_key]?.hot?.coverage"
          :hot-count="model?.metrics?.by_set[entry.set_key]?.hot?.count"
          :hot-mae="model?.metrics?.by_set[entry.set_key]?.hot?.mae"
        />
      </div>
      <StartupSchedule
        v-if="
          !live.canRecompute.value &&
          live.result.value.items.some((item) => item.is_recommended)
        "
        :entries="live.result.value.items"
        :now="live.now.value"
      />
      <!-- ⚠ 缺席的组合必须列出来：静默少几行 = 用户以为那些组合不存在 -->
      <DtNotice v-if="live.missingSets.value.length > 0" intent="warning">
        有 {{ live.missingSets.value.length }} 个服务组合没有出数：{{
          live.missingSets.value.join('、')
        }}
        —— 模型工件里没有这些机组，重训后可比。
      </DtNotice>
    </template>
  </section>
</template>
