<script setup lang="ts">
/** @fileoverview 标签旁的问号说明，悬停或聚焦可速览，点击可固定并复制。 */
import type { DtOverlaySide } from '../../overlay/placement'
import DtTooltip from '../DtTooltip/DtTooltip.vue'
import DtIcon from '../DtIcon/DtIcon.vue'
import DtPopover from '../DtPopover/DtPopover.vue'

withDefaults(
  defineProps<{
    text: string
    /** 无障碍名称，缺省「说明」。同一页有多个时给各自的字段名更好认。 */
    label?: string
    side?: DtOverlaySide
  }>(),
  { label: '说明', side: 'top' },
)
</script>

<template>
  <DtPopover class="dt-help-tip" :side="side" :panel-label="label">
    <template #default="{ toggle, isOpen, panelId }">
      <DtTooltip
        v-slot="{ describedby }"
        :content="text"
        :side="side"
        :disabled="isOpen"
      >
        <button
          type="button"
          class="dt-help-tip__button"
          :aria-label="label"
          aria-haspopup="dialog"
          :aria-expanded="isOpen"
          :aria-controls="panelId"
          :aria-describedby="describedby"
          @click.stop="toggle"
        >
          <DtIcon name="circle-question" :size="14" />
        </button>
      </DtTooltip>
    </template>
    <template #content>
      <p class="dt-help-tip__text">{{ text }}</p>
    </template>
  </DtPopover>
</template>

<style scoped lang="scss">
@use '../../styles/control' as ctl;

.dt-help-tip {
  vertical-align: middle;

  &__button {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: 0;
    border: none;
    border-radius: 50%;
    background: transparent;
    color: var(--text-disabled);
    cursor: pointer;
    transition: color 0.18s ease;

    &:hover {
      color: var(--accent-on-surface);
    }

    @include ctl.focus-ring;
  }

  &__text {
    margin: 0;
    color: var(--text-secondary);
    overflow-wrap: anywhere;
  }
}

@include ctl.reduced-motion {
  .dt-help-tip__button {
    transition: none;
  }
}
</style>
