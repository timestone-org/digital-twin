<script setup lang="ts">
/**
 * @fileoverview 一条绑定「指向哪个点位」的那一行：点位身份 + 一个挑点按钮。
 * 实时点位与历史序列两种来源把点位身份存在不同字段上，但这一行的样子完全相同，
 * 故只留一份；差异由调用方传进来的 `nodeKey` 与写回路径承担。
 *
 * 身份摆成一只只读值框（与上面那只下拉同高同底），而不是随内容涨的徽标：
 * `node_key` 前半截是 36 字的 source_id，撑得比整条右栏还宽。
 */
import { DtButton } from '@dt/ui'
import { computed } from 'vue'

import { usePointLabel } from '@/composables/usePointLabel'

const props = defineProps<{
  /** 当前指向的点位身份；空串 = 还没挑。 */
  nodeKey: string
  /**
   * 外层 `DtField` 给的控件 id 与描述 id。
   * ⚠ 不接的话，`DtField` 的 `<label for>` 指向一个不存在的元素：读屏念不出
   * 这一行叫什么，点标签也不会聚焦到挑点按钮上。
   */
  controlId?: string | undefined
  describedby?: string | undefined
}>()

const emit = defineEmits<{ pick: [] }>()

const label = usePointLabel(() => props.nodeKey)

const SEPARATOR = ':'
/** 36 位 UUID 数据源前缀：展示时隐藏，完整 nodeKey 留在 title 悬停里核对。 */
const UUID_SOURCE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:$/i

/**
 * 把 `{source_id}:{point_code}` 拆成前后两截，认得出编码就把它单独摆出来。
 * ⚠ 只切第一个冒号：source_id 是 UUID 不含冒号，而 point_code 可以含。
 */
const parts = computed(() => {
  const at = props.nodeKey.indexOf(SEPARATOR)
  if (at < 0) return { source: '', code: props.nodeKey, hideSource: false }
  const source = props.nodeKey.slice(0, at + 1)
  const code = props.nodeKey.slice(at + 1)
  return {
    source,
    code,
    hideSource: code !== '' && UUID_SOURCE_RE.test(source),
  }
})
</script>

<template>
  <div class="dt-point-ref">
    <!-- 全串挂 title：认人看点位名，要核对身份时靠悬停 -->
    <span
      v-if="nodeKey !== '' && label !== null"
      class="dt-point-ref__value dt-point-ref__value--named"
      :title="nodeKey"
    >
      <span class="dt-point-ref__name">{{ label.name }}</span>
      <span v-if="label.source !== ''" class="dt-point-ref__origin">
        · {{ label.source }}
      </span>
    </span>
    <!-- 名字没查到时退回身份串：36 位 UUID 前缀直接省去，完整 nodeKey 留在 title 悬停里 -->
    <span
      v-else-if="nodeKey !== ''"
      class="dt-point-ref__value"
      :title="nodeKey"
    >
      <span v-if="!parts.hideSource" class="dt-point-ref__source">{{
        parts.source
      }}</span>
      <span class="dt-point-ref__code">{{ parts.code }}</span>
    </span>
    <span v-else class="dt-point-ref__value dt-point-ref__value--empty">
      尚未选择点位
    </span>
    <DtButton
      :id="props.controlId"
      class="dt-point-ref__pick"
      size="sm"
      variant="outline"
      icon="search"
      :aria-describedby="props.describedby"
      @click="emit('pick')"
    >
      选择点位
    </DtButton>
  </div>
</template>

<style scoped lang="scss">
.dt-point-ref {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;

  &__value {
    display: flex;
    flex: 1;
    min-width: 0;
    align-items: center;
    height: var(--ctl-h-sm);
    padding: 0 var(--ctl-px-sm);
    border: 1px solid var(--border-default);
    border-radius: var(--ctl-r-sm);
    background: var(--surface-sunken);
    font-family: var(--font-mono);
    font-size: var(--ctl-fs-sm);
    line-height: 1;

    &--empty {
      color: var(--text-disabled);
      font-family: inherit;
    }

    &--named {
      gap: 4px;
      font-family: inherit;
    }
  }

  // 两截都能被省略号吃，但 source_id 先吃：点位编码才是认人的那一截
  &__source,
  &__code {
    min-width: 0;
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  &__source {
    flex: 0 100 auto;
    color: var(--text-disabled);
  }

  &__code {
    flex: 0 1 auto;
    color: var(--text-primary);
  }

  // 点位名是认人的那一截：先保住它，数据源名只用剩下的地方
  &__name,
  &__origin {
    overflow: hidden;
    white-space: nowrap;
    text-overflow: ellipsis;
  }

  &__name {
    flex: 0 0 auto;
    max-width: 100%;
    color: var(--text-primary);
  }

  &__origin {
    min-width: 0;
    flex: 0 1 auto;
    color: var(--text-disabled);
  }

  &__pick {
    flex-shrink: 0;
  }
}
</style>
