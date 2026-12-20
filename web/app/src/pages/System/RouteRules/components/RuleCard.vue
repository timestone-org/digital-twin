<script setup lang="ts">
/**
 * @fileoverview 路由规则卡片组件，展示判定顺序、匹配信息、所需权限及操作入口。
 */
import { computed } from 'vue'
import type { RouteRule } from '@dt/contracts'
import { DtCard } from '@dt/ui'

import { INACTIVE_CARD_VARS } from '../../scripts/cardVars'
import MethodTag from './MethodTag.vue'
import RuleBadges from './RuleBadges.vue'
import RuleCodes from './RuleCodes.vue'
import RulePattern from './RulePattern.vue'
import RuleRowActions from './RuleRowActions.vue'

const props = defineProps<{ rule: RouteRule; order: number }>()

const emit = defineEmits<{
  edit: [rule: RouteRule]
  'toggle-enabled': [rule: RouteRule]
  remove: [rule: RouteRule]
}>()

const cardVars = computed<Readonly<Record<string, string>>>(() =>
  props.rule.is_enabled ? {} : INACTIVE_CARD_VARS,
)
</script>

<template>
  <DtCard
    padding="sm"
    class="rule-card flex flex-col"
    :class="{ 'rule-card--off': !rule.is_enabled }"
    :style="cardVars"
  >
    <template #header>
      <div class="flex min-w-0 flex-1 flex-col">
        <div class="flex min-w-0 items-center gap-3">
          <span class="flex shrink-0 items-center gap-2">
            <span
              class="rule-card__step font-mono text-2xs text-accent-secondary"
              :title="`第 ${order} 个被检查`"
              >#{{ order }}</span
            >
            <span v-if="!rule.is_enabled" class="text-3xs text-text-disabled">
              不参与判定
            </span>
          </span>
          <MethodTag :method="rule.http_method" class="shrink-0" />
          <RuleBadges :rule="rule" emphasis class="ml-auto" />
        </div>
        <h2 class="m-0 mt-1 min-w-0 text-sm font-semibold">
          <RulePattern :rule="rule" wrap />
        </h2>
        <p class="m-0 mt-1 truncate text-2xs text-text-disabled">
          {{ rule.description || '未填写描述' }}
        </p>
      </div>
    </template>

    <div class="flex flex-1 flex-col gap-2">
      <div class="flex items-baseline justify-between gap-3">
        <span class="shrink-0 text-3xs text-text-disabled">需要权限</span>
        <RuleCodes
          class="min-w-0 flex-1 justify-end"
          :codes="rule.permission_codes"
          :mode="rule.match_mode"
        />
      </div>
      <div class="flex items-baseline justify-between gap-3">
        <span class="shrink-0 text-3xs text-text-disabled">
          优先级（数值越大，优先级越高）
        </span>
        <span class="font-mono text-xs text-text-primary">
          {{ rule.priority }}
        </span>
      </div>
      <RuleRowActions
        class="mt-auto border-t border-border-subtle pt-2"
        :rule="rule"
        @edit="emit('edit', rule)"
        @toggle-enabled="emit('toggle-enabled', rule)"
        @remove="emit('remove', rule)"
      />
    </div>
  </DtCard>
</template>

<style scoped lang="scss">
.rule-card {
  &__step {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 16px;
    height: 16px;
    padding: 0 4px;
    border: 1px solid var(--border-default);
    border-radius: var(--radius-pill);
    background: var(--surface-sunken);
  }

  &--off &__step {
    border-style: dashed;
    color: var(--text-disabled);
  }
}
</style>
