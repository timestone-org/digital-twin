<script setup lang="ts">
/** @fileoverview 点位引用字段，展示当前绑定点位并触发选择弹窗。 */
import { DtButton } from '@dt/ui'
import { computed } from 'vue'

import { usePointLabel } from '@/composables/usePointLabel'

const props = defineProps<{
  /** 当前绑定的点位标识，空串表示未选择。 */
  nodeKey: string
  /** 关联表单标签的控件标识。 */
  controlId?: string | undefined
  /** 关联辅助说明元素的标识。 */
  describedby?: string | undefined
}>()

const emit = defineEmits<{ pick: [] }>()

const label = usePointLabel(() => props.nodeKey)

const SEPARATOR = ':' // 点位标识分隔符
// UUID 数据源前缀匹配规则
const UUID_SOURCE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:$/i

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
