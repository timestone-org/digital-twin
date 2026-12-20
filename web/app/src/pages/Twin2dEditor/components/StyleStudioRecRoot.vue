<script setup lang="ts">
/**
 * @fileoverview 变体录制态下聚焦样式根时的属性面板，提供触发条件编辑、节点整体效果覆盖、
 * 已覆盖图元汇总跳转与重置功能。
 */
import type {
  Twin2dCondition,
  Twin2dPrim,
  Twin2dRootPatch,
  Twin2dSlot,
  Twin2dVariant,
} from '@dt/twin2d'
import { DtButton, DtNotice } from '@dt/ui'
import { computed } from 'vue'

import { findTwin2dPrim } from '../scripts/primOps'
import {
  variantDisplayLabel,
  withVariantPrimPatch,
} from '../scripts/styleStudioVariants'
import ConditionField from './inspector/prim/ConditionField.vue'
import RootPatchFields from './inspector/prim/RootPatchFields.vue'

const props = defineProps<{
  variant: Twin2dVariant
  prims: readonly Twin2dPrim[]
  slots: readonly Twin2dSlot[]
}>()

const emit = defineEmits<{
  update: [next: Twin2dVariant]
  pickPrim: [primId: string]
  exitRecording: []
  blur: []
}>()

const patchedRows = computed(() =>
  Object.entries(props.variant.patch)
    .filter(([, patch]) => Object.keys(patch).length > 0)
    .map(([primId, patch]) => ({
      primId,
      count: Object.keys(patch).length,
      exists: findTwin2dPrim(props.prims, primId) !== null,
    })),
)

/**
 * 更新当前录制变体的触发条件。
 * @param when 新的触发条件
 */
function writeWhen(when: Twin2dCondition | null): void {
  if (when !== null) emit('update', { ...props.variant, when })
}

/**
 * 更新当前录制变体的节点整体效果覆盖。
 * @param rootPatch 节点根效果覆盖配置
 */
function writeRoot(rootPatch: Twin2dRootPatch): void {
  emit('update', { ...props.variant, rootPatch })
}

/**
 * 清除指定图元在当前录制变体中的属性覆盖。
 * @param primId 图元标识
 */
function resetPrim(primId: string): void {
  emit('update', withVariantPrimPatch(props.variant, primId, {}))
}
</script>

<template>
  <div class="flex flex-col gap-3" data-test="studio-insp-rec-root">
    <DtNotice intent="warning" icon="sparkles">
      当前正在录制变体「{{
        variantDisplayLabel(variant)
      }}」。点选画布或左侧任意图元即可直接拖动或改样式；此处可调整触发条件与节点根效果。
    </DtNotice>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">触发条件</h4>
      <ConditionField
        :model-value="variant.when"
        :slots="slots"
        required
        data-test="studio-rec-when"
        @update:model-value="writeWhen"
        @blur="emit('blur')"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">节点整体效果覆盖</h4>
      <RootPatchFields
        :model-value="variant.rootPatch"
        data-test="studio-rec-root-patch"
        @update:model-value="writeRoot"
        @blur="emit('blur')"
      />
    </section>

    <section class="flex flex-col gap-1.5">
      <h4 class="text-xs font-medium text-text-secondary">
        已录制差异的图元（{{ patchedRows.length }}）
      </h4>
      <p
        v-if="patchedRows.length === 0"
        class="text-xs text-text-disabled"
        data-test="studio-rec-empty-patches"
      >
        尚未改动任何图元；点击画布上的图元拖动或修改颜色即可自动记录差异。
      </p>
      <div
        v-for="row in patchedRows"
        :key="row.primId"
        class="flex items-center gap-1 rounded border border-border-subtle bg-surface-sunken px-1.5 py-1"
        :data-test="`studio-rec-patch-row-${row.primId}`"
      >
        <button
          type="button"
          class="flex min-w-0 flex-1 items-center justify-between gap-2 rounded px-1.5 py-0.5 text-left text-2xs transition-colors hover:bg-surface-raised disabled:opacity-50"
          :class="row.exists ? 'text-text-primary' : 'text-state-danger'"
          :disabled="!row.exists"
          :data-test="`studio-rec-jump-${row.primId}`"
          @click="emit('pickPrim', row.primId)"
        >
          <span class="truncate font-mono">{{ row.primId }}</span>
          <span class="shrink-0 text-3xs text-text-secondary">
            {{ row.exists ? `${row.count} 项` : '已删除' }}
          </span>
        </button>
        <DtButton
          size="xs"
          variant="ghost"
          intent="danger"
          icon="refresh-cw"
          aria-label="重置该图元覆盖"
          title="恢复为基准样式"
          :data-test="`studio-rec-reset-${row.primId}`"
          @click="resetPrim(row.primId)"
        />
      </div>
    </section>

    <DtButton
      size="xs"
      variant="outline"
      intent="neutral"
      icon="close"
      block
      data-test="studio-rec-done"
      @click="emit('exitRecording')"
    >
      结束录制，返回基准态
    </DtButton>
  </div>
</template>
