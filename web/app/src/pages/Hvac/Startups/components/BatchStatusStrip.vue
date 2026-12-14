<script setup lang="ts">
/**
 * @fileoverview 抽取批次的状态条：当前批次、进度、时间窗与两条提醒。
 *
 * ⚠ 指纹不符（`is_stale`）说明屏幕上这份数据是按**另一套规则**算出来的，
 * 必须显式提醒重算；没算过是另一回事，要人做的事不同。
 * ⚠ `unmatched_exclusion_count` 非零要说出来：那些人工排除在重算后对不上任何
 * 事件了，人的判断正在悄悄流失。
 * ⚠ 重算键要 ac:manage：页面是 ac:view 进得来的，但后端三个写端点挂的是
 * ManageDep，不挡的话只读账号会点出一串 403。
 * ⚠ `logic_version` 是判定规则本身的版本，不是这一批的序号：它挨着事件数与
 * 时间窗摆着，写成「逻辑版本」会被读成每抽一次就 +1 的计数器。
 */
import { computed } from 'vue'
import type {
  SourceRange,
  StartupBatch,
  StartupSourceCheck,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtDateTimeInput,
  DtHelpTip,
  DtNotice,
  DtProgress,
  DtTag,
} from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'

import SourceChecks from './SourceChecks.vue'
import PermGuard from '@/components/PermGuard.vue'
import {
  batchProgress,
  describeSourceRange,
  formatWindow,
  isFullHistory,
  rebuildRangeProblem,
} from '../scripts/startupView'

const props = defineProps<{
  batch: StartupBatch | null
  /** 批次还在取；取回来之前不下「没抽取过」「没数据源」的结论。 */
  loading?: boolean
  isStale: boolean
  rebuilding: boolean
  /** 要抽哪一段，UTC RFC3339；两端都是空串表示全部可用历史。 */
  from: string
  to: string
  /** 整房可用历史并集；为空时由逐台诊断说明原因。 */
  sourceRange: SourceRange | null
  sourceChecks?: StartupSourceCheck[] | null
}>()

const emit = defineEmits<{
  rebuild: []
  retry: []
  'update:from': [value: string]
  'update:to': [value: string]
}>()

const rangeProblem = computed(() =>
  rebuildRangeProblem({ from: props.from, to: props.to }),
)
const isFull = computed(() => isFullHistory({ from: props.from, to: props.to }))
const sourceText = computed(() => describeSourceRange(props.sourceRange))

const isRunning = computed(() => props.batch?.status === 'running')
const progress = computed(() =>
  props.batch === null ? 0 : batchProgress(props.batch),
)
const unmatched = computed(() => props.batch?.unmatched_exclusion_count ?? 0)
</script>

<template>
  <div
    class="flex max-h-[35vh] shrink-0 flex-col gap-2 overflow-y-auto rounded-lg border border-border-subtle bg-surface-raised px-4 py-3"
  >
    <div class="flex flex-wrap items-center gap-3 text-xs">
      <template v-if="batch === null && loading">
        <span class="text-text-disabled">正在读取抽取批次…</span>
      </template>
      <template v-else-if="batch === null">
        <span class="text-text-secondary">暂无开机事件抽取记录</span>
      </template>
      <template v-else>
        <DtTag :intent="batch.status === 'failed' ? 'danger' : 'neutral'">
          {{ batch.episode_count }} 条事件
        </DtTag>
        <span class="text-text-secondary">{{ formatWindow(batch) }}</span>
        <span class="inline-flex items-center gap-1 text-text-disabled">
          抽取逻辑 v{{ batch.logic_version }}
          <DtHelpTip
            label="抽取逻辑"
            text="用于标识开机事件的判定规则。只有抽取逻辑发生变化时才更新版本，使用相同规则重复抽取不会改变版本号。"
          />
        </span>
      </template>
      <SourceChecks
        v-if="sourceChecks || (sourceRange === null && !loading)"
        :checks="sourceChecks ?? null"
        :loading="loading ?? false"
        @retry="emit('retry')"
      />
    </div>

    <PermGuard :codes="[PERMISSION_CODES.acManage]">
      <div class="flex flex-wrap items-center gap-3">
        <template v-if="sourceRange">
          <div class="w-52">
            <DtDateTimeInput
              size="sm"
              :model-value="from"
              label="抽取起始"
              :min="sourceRange?.start"
              :max="sourceRange?.end"
              :aria-invalid="rangeProblem !== null"
              @update:model-value="emit('update:from', $event)"
            />
          </div>
          <div class="w-52">
            <DtDateTimeInput
              size="sm"
              :model-value="to"
              label="抽取结束"
              :min="sourceRange?.start"
              :max="sourceRange?.end"
              @update:model-value="emit('update:to', $event)"
            />
          </div>
          <div class="flex min-w-0 flex-1 flex-col gap-1 text-xs">
            <span
              :class="isFull ? 'text-accent-primary' : 'text-text-disabled'"
            >
              {{ isFull ? '当前：全部历史' : '当前：自定义区间' }}
            </span>
            <span v-if="sourceText !== ''" class="text-text-secondary">
              {{ sourceText }}
            </span>
          </div>
        </template>
        <!-- ⚠ 触发重算要 ac:manage（后端挂的是 ManageDep），页面本身只要
         ac:view——只读账号不该看见一颗点了就 403 的键 -->
        <!-- ⚠ 这颗键在「还没抽取过」时也必须在：把它放进 v-else 分支里，
         第一次抽取就没有入口，而没抽过恰恰是最需要这颗键的时候 -->

        <DtButton
          class="ml-auto self-end"
          size="sm"
          variant="outline"
          :loading="rebuilding"
          :disabled="isRunning || rangeProblem !== null || sourceRange === null"
          @click="emit('rebuild')"
        >
          {{ batch === null ? '开始抽取' : '重新抽取' }}
        </DtButton>
      </div>
      <p v-if="rangeProblem" role="alert" class="m-0 text-xs text-state-danger">
        {{ rangeProblem }}
      </p>
    </PermGuard>

    <template v-if="batch !== null">
      <!-- 重算期间照常显示上一批次的完整数据，这里只多一条进度 -->
      <div v-if="isRunning" class="flex items-center gap-2">
        <DtProgress class="flex-1" :value="progress" />
        <span class="text-xs text-text-secondary">
          正在抽取 {{ batch.shard_done }} / {{ batch.shard_total }} 个分片；
          下面仍是上一批次的完整结果
        </span>
      </div>

      <PageWarning
        v-if="isStale"
        title="开机事件需要重新抽取"
        message="抽取参数或判定逻辑已更改，当前数据仍按旧规则计算。请重新抽取。"
      />

      <PageWarning
        v-if="unmatched > 0"
        title="人工排除记录未匹配"
        :message="`有 ${unmatched} 条人工排除在本批次中没有匹配的开机事件，请复核。`"
      />

      <DtNotice v-if="batch.status === 'failed'" intent="danger">
        最近一次抽取失败，当前数据可能不完整。请重新抽取。
      </DtNotice>
    </template>
  </div>
</template>
