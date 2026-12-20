<script setup lang="ts">
/** @fileoverview 绑定提示弹窗，展示大屏创建后仍需处理的未匹配点位绑定与派生绑定告警。 */
import { DtButton, DtModal, DtNotice, DtTag } from '@dt/ui'
import type { ComputedBindingWarning, UnresolvedBinding } from '@dt/contracts'

defineProps<{
  open: boolean
  count: number
  computedWarnings?: readonly ComputedBindingWarning[] | undefined
  list: readonly UnresolvedBinding[]
  dashboardName?: string | undefined
}>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  preview: []
  dismiss: []
}>()
</script>

<template>
  <DtModal
    :model-value="open"
    :title="
      computedWarnings?.length
        ? '已创建，部分绑定需要检查'
        : '大屏已创建，部分点位未匹配'
    "
    :description="dashboardName"
    width="40rem"
    @update:model-value="emit('update:open', $event)"
  >
    <div class="flex flex-col gap-3">
      <DtNotice v-if="count > 0" intent="warning" icon="alert-triangle">
        有 {{ count }} 条绑定引用了当前环境中不存在的点位。系统已保留原绑定，
        相关位置暂时无法显示数据。请在大屏编辑器中重新选择点位。
      </DtNotice>

      <div v-if="list.length > 0" class="dt-unresolved">
        <div
          v-for="item in list"
          :key="`${item.nodeKey}|${item.fieldKey}`"
          class="dt-unresolved__row"
        >
          <DtTag size="sm" intent="warning">{{ item.sourceKind }}</DtTag>
          <span class="text-text-secondary">{{ item.fieldKey }}</span>
          <span class="dt-unresolved__key" :title="item.nodeKey">
            {{ item.nodeKey }}
          </span>
          <span class="dt-unresolved__why">{{ item.reason }}</span>
        </div>
      </div>
      <DtNotice
        v-if="computedWarnings?.length"
        intent="warning"
        icon="alert-triangle"
      >
        派生绑定已按原样保留。可在大屏编辑器中修正下列运算规格。
      </DtNotice>
      <ul v-if="computedWarnings?.length" class="dt-unresolved">
        <li
          v-for="item in computedWarnings"
          :key="`${item.nodeClientKey}|${item.fieldKey}|${item.field}|${item.reason}`"
          class="dt-unresolved__computed"
        >
          <span
            >{{ item.moduleType }} · {{ item.nodeClientKey }} ·
            {{ item.fieldKey }}</span
          >
          <span class="dt-unresolved__why"
            >{{ item.field }} · {{ item.message }}</span
          >
        </li>
      </ul>
    </div>

    <template #footer>
      <DtButton variant="ghost" @click="emit('dismiss')"> 留在此页 </DtButton>
      <DtButton icon="play" @click="emit('preview')"> 预览大屏 </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-unresolved {
  max-height: 16rem;
  overflow-y: auto;
  border: 1px solid var(--border-subtle);
  border-radius: var(--radius-md);

  &__row {
    display: flex;
    gap: 10px;
    align-items: center;
    padding: 6px 10px;
    border-bottom: 1px solid var(--border-subtle);
    font-size: 12px;

    &:last-child {
      border-bottom: 0;
    }
  }

  &__key {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    color: var(--text-disabled);
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  &__computed {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding: 6px 10px;
    font-size: 12px;
    overflow-wrap: anywhere;
  }

  &__why {
    color: var(--state-warning-on-surface);
  }
}
</style>
