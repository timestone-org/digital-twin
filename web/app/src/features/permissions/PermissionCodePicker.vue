<script setup lang="ts">
/**
 * @fileoverview 按分组勾选权限码，供角色权限、用户直权与路由规则复用；更新时以完整选中集合覆盖。
 */
import type { PermissionGroup } from '@dt/contracts'
import { DtCheckbox, DtTag } from '@dt/ui'

import { hasRisk, riskTag } from './riskTags'

const props = defineProps<{
  groups: readonly PermissionGroup[]
  modelValue: ReadonlySet<string>
  /** 只读展示的码。 */
  locked?: ReadonlySet<string> | undefined
  /** 同时由其他来源授予的码。 */
  inherited?: ReadonlySet<string> | undefined
}>()

const emit = defineEmits<{ 'update:modelValue': [value: Set<string>] }>()

/**
 * 切换指定权限码的勾选状态并输出更新后的完整集合。
 * @param code 权限码
 * @param checked 是否选中
 */
function toggle(code: string, checked: boolean): void {
  if (props.locked?.has(code)) return
  const next = new Set(props.modelValue)
  if (checked) next.add(code)
  else next.delete(code)
  emit('update:modelValue', next)
}
</script>

<template>
  <div class="dt-form-grid">
    <section v-for="group in groups" :key="group.code">
      <h3 class="m-0 mb-2 text-sm font-semibold text-text-secondary">
        {{ group.label }}
      </h3>
      <ul class="m-0 flex list-none flex-col gap-2 p-0">
        <li
          v-for="item in group.items"
          :key="item.code"
          class="flex items-center justify-between gap-3"
        >
          <DtCheckbox
            class="permission-code min-w-0 flex-1"
            :model-value="modelValue.has(item.code)"
            :disabled="locked?.has(item.code) ?? false"
            @update:model-value="toggle(item.code, $event)"
          >
            <span class="text-[13px] text-text-primary">{{ item.name }}</span>
            <code class="break-all text-2xs text-text-disabled">{{
              item.code
            }}</code>
          </DtCheckbox>
          <DtTag v-if="inherited?.has(item.code)" intent="primary">
            角色已含
          </DtTag>
          <DtTag
            v-else-if="hasRisk(item.kind)"
            :intent="riskTag(item.kind).intent"
          >
            {{ riskTag(item.kind).label }}
          </DtTag>
        </li>
      </ul>
    </section>
  </div>
</template>

<style scoped lang="scss">
.permission-code.dt-checkbox {
  display: grid;
  grid-template-columns: var(--ctl-box-sm) minmax(0, 1fr);
  gap: 2px 8px;

  :deep(.dt-checkbox__box) {
    grid-row: 1 / 3;
  }

  code {
    grid-column: 2;
  }
}
</style>
