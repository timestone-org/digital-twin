<script setup lang="ts">
/** @fileoverview 房间预测配置及其试算和发布入口。 */
import { type AcModel, PERMISSION_CODES } from '@dt/contracts'
import { DtTag } from '@dt/ui'
import { useAuthStore } from '@/stores/auth'
import { predictionModeLabel } from '@/features/hvac/modelView'
defineProps<{ models: readonly AcModel[] }>()
const auth = useAuthStore()
function detail(id: string, target: string) {
  return { path: '/hvac/models/' + id, query: { from: 'studio', tab: target } }
}
</script>
<template>
  <section
    class="max-w-6xl rounded-lg border border-border-subtle bg-surface-raised p-4"
  >
    <div class="mb-3 flex flex-wrap items-center justify-between gap-2">
      <h3 class="font-display text-base font-semibold">预测配置</h3>
    </div>
    <p v-if="!models.length" class="text-sm text-text-secondary">
      {{
        auth.can([PERMISSION_CODES.acManage, PERMISSION_CODES.modelingPublish])
          ? '在「工作流与训练」选择一次成功的训练，点击「用于房间预测」即可创建配置并关联 OPC UA 点位。'
          : '该房间尚无预测配置。拥有预测管理和模型发布权限的人员可采用训练版本。'
      }}
    </p>
    <article
      v-for="model in models"
      :key="model.id"
      class="flex flex-wrap items-center justify-between gap-3 border-t border-border-subtle py-3"
    >
      <div class="flex flex-wrap items-center gap-2">
        <h4 class="font-medium">
          {{ model.name }}
        </h4>
        <DtTag size="sm">
          {{ predictionModeLabel(model.prediction_mode) }}
        </DtTag>
      </div>
      <div class="flex flex-wrap gap-4 text-sm text-accent-on-surface">
        <RouterLink :to="detail(model.id, 'workflow')">
          {{
            auth.can([
              PERMISSION_CODES.acManage,
              PERMISSION_CODES.modelingPublish,
            ])
              ? '绑定工作流版本'
              : '查看工作流绑定'
          }}
        </RouterLink>
        <RouterLink
          v-if="model.trained_at || model.prediction_mode === 'shutdown'"
          :to="
            detail(
              model.id,
              model.prediction_mode === 'shutdown'
                ? 'shutdown-loss'
                : 'recommend',
            )
          "
        >
          预测试算
        </RouterLink>
        <RouterLink :to="detail(model.id, 'publication')">
          OPC UA 点位
        </RouterLink>
      </div>
    </article>
  </section>
</template>
