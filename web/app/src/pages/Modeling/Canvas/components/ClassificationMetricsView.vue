<script setup lang="ts">
/**
 * @fileoverview 分类这一屏：混淆矩阵 + 真实占比对预测占比 + 逐类总账 + 正类判定
 * （设计规格 §5-21）。指标卡在派发外壳 `MetricsView.vue` 上。
 *
 * ⚠ 矩阵与总账各答各的问题，不许互相复述：矩阵读的是「这一类的行数流向哪儿」，
 * 精确率与召回率分别贴在列脚与行尾，位置本身就是口径；总账读的是「哪一类最
 * 弱」，给的是矩阵横扫半天也读不出的 F1、最常错判去向，并且能排序、能复制。
 */
import type { DtTableColumn, DtTableSort } from '@dt/contracts'
import { DtCard, DtNotice, DtTable, DtTag } from '@dt/ui'
import { computed, ref } from 'vue'

import type { BarListItem } from '../scripts/barList'
import {
  DEFAULT_LEDGER_SORT,
  buildClassLedger,
  sortLedger,
} from '../scripts/classLedger'
import { buildMatrixStats } from '../scripts/matrixStats'
import { grouped, niceNumber } from '../scripts/numbers'
import { positiveClassOf } from '../scripts/positiveClass'
import type { MetricsPreview } from '../scripts/preview'

import BarList from './BarList.vue'
import MatrixTable from './MatrixTable.vue'

const props = withDefaults(
  defineProps<{
    preview: MetricsPreview
    positiveLabel?: number | null | undefined
    average?: string | undefined
  }>(),
  { positiveLabel: null },
)

const LEDGER_COLUMNS: readonly DtTableColumn[] = [
  { key: 'label', label: '类目', width: '11rem', align: 'left' },
  {
    key: 'support',
    label: '支持度',
    width: '6rem',
    align: 'right',
    sortable: true,
  },
  { key: 'f1', label: 'F1', width: '6rem', align: 'right', sortable: true },
  {
    key: 'miss',
    label: '最常错判成',
    width: '11rem',
    align: 'left',
    sortable: true,
  },
]

interface LedgerView {
  readonly id: string
  readonly label: string
  readonly support: string
  readonly f1: string
  readonly miss: string
  readonly isPositive: boolean
}

const stats = computed(() =>
  buildMatrixStats(props.preview.labels, props.preview.matrix),
)

const positive = computed(() =>
  props.average && props.average !== 'binary'
    ? { kind: 'unknown' as const, label: '' }
    : positiveClassOf(
        stats.value.classes,
        props.preview.metrics,
        props.positiveLabel,
      ),
)

const sort = ref<DtTableSort>({ ...DEFAULT_LEDGER_SORT })

const rows = computed<LedgerView[]>(() =>
  sortLedger(buildClassLedger(stats.value), sort.value).map((row) => ({
    id: row.id,
    label: row.label,
    support: grouped(row.support),
    f1: niceNumber(row.f1),
    miss:
      row.missCount === 0
        ? '没有错判'
        : `${row.missLabel} ${grouped(row.missCount)} 行`,
    isPositive:
      positive.value.kind === 'found' && positive.value.label === row.label,
  })),
)

/** 真实占比与预测占比并排：模型是不是全押多数类，一看就穿帮。 */
const shares = computed<BarListItem[]>(() =>
  stats.value.classes.map((item) => ({
    name: item.label,
    before: item.actualShare,
    after: item.predictedShare,
  })),
)

const SHARE_LABELS: readonly [string, string] = ['真实占比', '预测占比']

const MATRIX_CAPTION =
  '行代表实际类别，列代表预测类别。对角线颜色越深，召回率越高。其他单元格颜色越深，误分类样本越多。矩阵显示本次评估的实际结果，调整试算阈值不会改变该矩阵。'

/** 测试集一行都没有时四个指标与矩阵一起没有，这不是「模型很差」。 */
const isEmptyTest = computed(
  () => stats.value.issue === '' && stats.value.total === 0,
)

const hasClasses = computed(() => stats.value.classes.length > 0)

const positiveText = computed(
  () => `正类：${positive.value.label}——精确率 / 召回率 / F1 都是相对它算的`,
)
</script>

<template>
  <div class="dt-ml-clf">
    <DtNotice
      v-if="props.average === 'macro' || props.average === 'weighted'"
      intent="info"
      >{{
        props.average === 'macro'
          ? '当前指标按各类等权计算宏平均，不对应单一正类。'
          : '当前指标按各类真实样本数加权，不对应单一正类。'
      }}</DtNotice
    >
    <DtNotice v-if="isEmptyTest" intent="warning">
      测试集为空，无法计算分类指标和混淆矩阵。
    </DtNotice>
    <!-- ⚠ 旧运行没有冻结正类参数时，才按指标反查；对不上不猜。 -->
    <p v-if="positive.kind === 'found'" class="dt-ml-clf__positive">
      <DtTag intent="primary" size="sm">{{ positiveText }}</DtTag>
    </p>
    <DtNotice v-else-if="positive.kind === 'absent'" intent="danger">
      测试集中没有实际正类样本，也没有预测为正类的样本。精确率和召回率均无定义。
    </DtNotice>
    <DtNotice v-else-if="positive.kind === 'ambiguous'" intent="info">
      多个类别的精确率和召回率相同，无法从摘要确定正类。
    </DtNotice>
    <div class="dt-ml-clf__stack">
      <!-- ⚠ 一屏上可能有两张矩阵：概率侧的滑杆会另摆一张随阈值走的。这一句
           把这一张钉在打分结果上，且它在多分类（没有阈值可言）上同样为真 -->
      <MatrixTable
        :labels="props.preview.labels"
        :matrix="props.preview.matrix"
        :caption="MATRIX_CAPTION"
      />
      <BarList
        v-if="hasClasses"
        mode="pairs"
        :items="shares"
        :pair-labels="SHARE_LABELS"
        caption="真实占比对预测占比——两排差得远，说明模型在往某一类上押"
      />
      <DtCard v-if="hasClasses" padding="none" class="dt-ml-clf__ledger-card">
        <div class="dt-ml-clf__ledger">
          <DtTable
            :columns="LEDGER_COLUMNS"
            :rows="rows"
            :sort="sort"
            min-width="30rem"
            @update:sort="sort = $event"
          >
            <template #cell-label="{ row }">
              <span class="dt-ml-clf__name">{{ row.label }}</span>
              <DtTag v-if="row.isPositive" intent="primary" size="sm">
                正类
              </DtTag>
            </template>
            <template #cell-support="{ row }">{{ row.support }}</template>
            <template #cell-f1="{ row }">{{ row.f1 }}</template>
            <template #cell-miss="{ row }">{{ row.miss }}</template>
          </DtTable>
        </div>
      </DtCard>
    </div>
    <p v-if="hasClasses" class="dt-ml-clf__note">
      分类明细默认按 F1 升序排列。点击列标题可切换排序方式。比率 指标范围为 0 至
      1。分母为 0 时指标无定义，显示为「—」。
    </p>
  </div>
</template>

<style scoped lang="scss">
.dt-ml-clf {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__positive {
    margin: 0;
  }

  &__name {
    margin-right: 0.375rem;
  }

  // 三块摞在一起要读成一块：矩阵有多宽，占比条与逐类总账就跟着多宽。
  // ⚠ 宽度只能由矩阵这一头定：热力表按列宽自然排布（`MatrixTable` 的 `__board`
  // 是 fit-content），另两块若各自铺满整屏，右边缘就会从矩阵旁边探出一大截
  &__stack {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    width: fit-content;
    max-width: 100%;
  }

  &__ledger-card {
    overflow: hidden;
  }

  // 完整数据区不许把弹窗顶到十几屏高（规格 §3.1）
  &__ledger {
    overflow: auto;
    max-height: 28rem;
  }

  // 行高跟着矩阵的格子走：两块摞在一起时，行距不一样最先露馅
  &__ledger :deep(.dt-table td) {
    padding: 6px 12px;
  }

  &__ledger :deep(.dt-table th) {
    padding: 8px 12px;
  }

  &__note {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
