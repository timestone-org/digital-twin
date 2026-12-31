<script setup lang="ts">
/**
 * @fileoverview 模型结构说明块，按需展示解释方差、载荷、散点图、特征重要性、部分依赖曲线、训练取值区间与代表树。
 */
import { DtEmpty, DtHelpTip } from '@dt/ui'
import { computed } from 'vue'

import { cloudPanels } from '../scripts/fitClouds'
import type { ScatterRule, ScatterSeries } from '../scripts/scatterGeometry'
import type { ReportBlock } from '../scripts/reportBlocks'
import {
  MAX_EXPLAINED,
  MAX_IMPORTANCES,
  MAX_PDP,
  MAX_RANGES,
  capNote,
  explainedView,
  importanceRows,
  importanceSummary,
  loadingsView,
  blockNotes,
  pdpPanels,
  rangeRows,
  rangeSummary,
  treeView,
} from '../scripts/structureParts'

import BarList from './BarList.vue'
import LoadingsGrid from './LoadingsGrid.vue'
import ScatterPlot from './ScatterPlot.vue'
import TreeOutline from './TreeOutline.vue'

const props = defineProps<{ block: ReportBlock }>()

const payload = computed(() => props.block.payload)

const explained = computed(() => explainedView(payload.value))
const loadings = computed(() => loadingsView(payload.value))
const importances = computed(() => importanceRows(payload.value))
const ranges = computed(() => rangeRows(payload.value))
const panels = computed(() => pdpPanels(payload.value))
const clouds = computed(() => cloudPanels(payload.value))
const tree = computed(() => treeView(payload.value))
const notes = computed(() => blockNotes(payload.value))

/** 累计解释方差折线数据。 */
const cumulative = computed<ScatterSeries[]>(() => [
  { name: '累计解释方差比', points: explained.value.curve, draw: 'both' },
])

const enoughRules = computed<ScatterRule[]>(() => [
  { at: explained.value.enoughRule, label: '80% 参考线', intent: 'reference' },
])

/** 各特征的部分依赖曲线小图配置。 */
const curves = computed(() =>
  panels.value.map((one) => ({
    key: one.key,
    name: one.name,
    summary: one.summary,
    series: [
      { name: one.name, points: one.points, draw: 'both' },
    ] satisfies ScatterSeries[],
  })),
)

const summaries = computed(() => ({
  importances: importanceSummary(importances.value),
  ranges: rangeSummary(ranges.value),
}))

/** 各项模型结构数据达到展示上限时的提示文案。 */
const cuts = computed(() => ({
  explained: capNote(explained.value.rows.length, MAX_EXPLAINED, '解释方差'),
  importances: capNote(importances.value.length, MAX_IMPORTANCES, '重要性'),
  pdp: capNote(panels.value.length, MAX_PDP, '部分依赖曲线'),
  ranges: capNote(ranges.value.length, MAX_RANGES, '训练取值区间'),
}))

/** 是否没有任何可展示的模型结构数据。 */
const isEmpty = computed(
  () =>
    explained.value.isBlank &&
    loadings.value.isBlank &&
    tree.value.isBlank &&
    importances.value.length === 0 &&
    ranges.value.length === 0 &&
    panels.value.length === 0 &&
    clouds.value.length === 0,
)
</script>

<template>
  <section class="dt-ml-structure">
    <p class="dt-ml-structure__title">{{ props.block.title }}</p>
    <DtEmpty
      v-if="isEmpty"
      size="inline"
      title="暂无模型结构数据"
      hint="当前步骤未返回可供展示的特征重要性、主成分载荷或代表树等数据。"
    />
    <div v-if="!explained.isBlank" class="dt-ml-structure__part">
      <p class="dt-ml-structure__part-title">
        主成分解释方差比例
        <DtHelpTip
          label="解释方差比例说明"
          text="各主成分分别保留的原始数据变异比例。累计比例可用于判断保留多少个主成分。"
        />
      </p>
      <BarList
        :items="explained.rows"
        caption="各主成分的解释方差比例，范围为 0 至 1"
      />
      <ScatterPlot
        mode="series"
        :series="cumulative"
        :rules="enoughRules"
        x-label="主成分数量"
        y-label="累计比例"
        caption="累计解释方差"
      />
      <p class="dt-ml-structure__summary">{{ explained.summary }}</p>
      <p v-if="cuts.explained !== ''" class="dt-ml-structure__cut">
        {{ cuts.explained }}
      </p>
    </div>
    <div v-if="!loadings.isBlank" class="dt-ml-structure__part">
      <p class="dt-ml-structure__part-title">
        主成分载荷
        <DtHelpTip
          label="主成分载荷说明"
          text="载荷反映原始特征与主成分的关系。绝对值越大，关联越强，正负号表示方向。"
        />
      </p>
      <LoadingsGrid :view="loadings" />
      <p class="dt-ml-structure__summary">{{ loadings.summary }}</p>
      <p v-if="loadings.cutNote !== ''" class="dt-ml-structure__cut">
        {{ loadings.cutNote }}
      </p>
    </div>
    <div v-for="one in clouds" :key="one.key" class="dt-ml-structure__part">
      <ScatterPlot
        :mode="one.mode"
        :series="one.series"
        :x-label="one.xLabel"
        :y-label="one.yLabel"
      />
    </div>
    <div v-if="importances.length > 0" class="dt-ml-structure__part">
      <p class="dt-ml-structure__part-title">特征重要性</p>
      <BarList
        :items="importances"
        caption="数值越大，模型对该特征的依赖程度通常越高。"
      />
      <p class="dt-ml-structure__summary">{{ summaries.importances }}</p>
      <p v-if="cuts.importances !== ''" class="dt-ml-structure__cut">
        {{ cuts.importances }}
      </p>
    </div>
    <div v-if="curves.length > 0" class="dt-ml-structure__part">
      <p class="dt-ml-structure__part-title">
        部分依赖曲线
        <DtHelpTip
          label="部分依赖曲线说明"
          text="改变一个特征的取值，观察模型平均预测值随之变化的趋势。曲线描述模型响应，不能据此判断因果关系。"
        />
      </p>
      <div class="dt-ml-structure__panels">
        <figure v-for="one in curves" :key="one.key">
          <ScatterPlot
            mode="series"
            :series="one.series"
            :x-label="one.name"
            y-label="预测值"
          />
          <figcaption>{{ one.summary }}</figcaption>
        </figure>
      </div>
      <p v-if="cuts.pdp !== ''" class="dt-ml-structure__cut">{{ cuts.pdp }}</p>
    </div>
    <div v-if="ranges.length > 0" class="dt-ml-structure__part">
      <p class="dt-ml-structure__part-title">训练取值区间</p>
      <BarList
        :items="ranges"
        mode="range"
        caption="训练数据中的特征取值范围。超出该范围时需谨慎解读预测结果。"
      />
      <p class="dt-ml-structure__summary">{{ summaries.ranges }}</p>
      <p v-if="cuts.ranges !== ''" class="dt-ml-structure__cut">
        {{ cuts.ranges }}
      </p>
    </div>
    <div v-if="!tree.isBlank" class="dt-ml-structure__part">
      <p class="dt-ml-structure__part-title">
        代表树（最多展示 {{ tree.depth }} 层）<DtHelpTip
          label="代表树说明"
          text="仅展示集成模型中的一棵决策树，便于查看分裂条件。最终预测由多棵树共同决定。"
        />
      </p>
      <TreeOutline :branches="tree.roots" />
      <p class="dt-ml-structure__summary">{{ tree.summary }}</p>
      <p v-if="tree.cutNote !== ''" class="dt-ml-structure__cut">
        {{ tree.cutNote }}
      </p>
    </div>
    <p
      v-for="note in notes"
      :key="note.text"
      class="dt-ml-structure__note"
      :class="`dt-ml-structure__note--${note.level}`"
    >
      {{ note.text }}
    </p>
  </section>
</template>

<style scoped lang="scss">
.dt-ml-structure {
  display: flex;
  flex-direction: column;
  gap: 0.75rem;

  &__part {
    display: flex;
    flex-direction: column;
    gap: 0.375rem;
  }

  &__panels {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(44rem, 100%), 44rem));
    gap: 0.75rem;

    figure {
      margin: 0;
    }

    figcaption {
      margin-top: 0.25rem;
      color: var(--text-secondary);
      font-size: var(--ctl-hint-fs-sm);
    }
  }

  &__title {
    margin: 0;
    color: var(--text-primary);
    font-size: var(--ctl-hint-fs-md);
    font-weight: 600;
  }

  &__part-title {
    margin: 0;
    color: var(--text-secondary);
    font-size: var(--ctl-hint-fs-md);
  }

  &__summary,
  &__note {
    margin: 0;
    font-size: var(--ctl-hint-fs-sm);
  }

  &__summary {
    color: var(--text-primary);
  }

  &__note--hint {
    color: var(--text-secondary);
  }

  &__note--alert {
    padding: 0.375rem 0.5rem;
    border: 1px solid var(--state-warning);
    border-radius: var(--radius-sm);
    background: rgba(var(--state-warning-rgb), 0.08);
    color: var(--text-primary);
  }

  &__cut {
    margin: 0;
    color: var(--state-warning-on-surface);
    font-size: var(--ctl-hint-fs-sm);
  }
}
</style>
