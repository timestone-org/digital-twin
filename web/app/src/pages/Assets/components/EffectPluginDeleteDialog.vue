<script setup lang="ts">
/** @fileoverview 删除特效插件弹窗：删除前核查模型引用清单，存在占用时禁用确认操作。 */
import type { EffectPlugin } from '@dt/contracts'
import { DtButton, DtModal, DtNotice, DtSpinner, useToast } from '@dt/ui'
import { computed, inject, onUnmounted, ref, watch } from 'vue'
import { routeLocationKey, routerKey } from 'vue-router'

import {
  deleteEffectPlugin,
  listEffectPluginReferences,
  type EffectPluginRef,
} from '@/api/effectPlugins'
import { useRacedFetch } from '@/composables/useRacedFetch'

const props = defineProps<{
  modelValue: boolean
  plugin: EffectPlugin | null
}>()

const emit = defineEmits<{
  'update:modelValue': [open: boolean]
  deleted: [pluginId: string]
  openModel: [assetId: string]
}>()

const toast = useToast()
const route = inject(routeLocationKey, null)
const router = inject(routerKey, null)
const raced = useRacedFetch()

const loadingRefs = ref(false)
const deleting = ref(false)
const refsError = ref('')
const deleteError = ref('')
const refs = ref<EffectPluginRef[]>([])

const isInUse = computed(
  () => (props.plugin?.referenceCount ?? 0) > 0 || refs.value.length > 0,
)

const confirmDisabled = computed(
  () =>
    props.plugin === null ||
    loadingRefs.value ||
    deleting.value ||
    refsError.value !== '' ||
    isInUse.value,
)

/**
 * 加载引用指定特效插件的模型清单。
 * @param pluginId 特效插件 ID
 */
function loadReferences(pluginId: string): void {
  loadingRefs.value = true
  refsError.value = ''
  void raced.run((signal) => listEffectPluginReferences(pluginId, signal), {
    ok: (rows) => {
      refs.value = rows
    },
    fail: (caught) => {
      refsError.value =
        caught instanceof Error ? caught.message : '核查引用模型失败'
    },
    settled: () => {
      loadingRefs.value = false
    },
  })
}

watch(
  [() => props.modelValue, () => props.plugin?.id ?? null],
  ([open, pluginId]) => {
    raced.cancel()
    refs.value = []
    refsError.value = ''
    deleteError.value = ''
    loadingRefs.value = false
    deleting.value = false
    if (open && pluginId !== null) {
      loadReferences(pluginId)
    }
  },
  { immediate: true },
)

onUnmounted(raced.cancel)

/** 非删除状态下关闭弹窗。 */
function close(): void {
  if (deleting.value) return
  emit('update:modelValue', false)
}

/**
 * 关闭弹窗并跳转到引用该插件的目标模型。
 * @param assetId 目标模型资产 ID
 */
function onViewModel(assetId: string): void {
  emit('update:modelValue', false)
  if (router !== null && route !== null) {
    void router.replace({
      query: { ...route.query, kind: 'model', assetId },
    })
  }
  emit('openModel', assetId)
}

/** 确认并执行特效插件删除操作。 */
async function confirmDelete(): Promise<void> {
  const target = props.plugin
  if (target === null || confirmDisabled.value) return
  deleting.value = true
  deleteError.value = ''
  try {
    await deleteEffectPlugin(target.id)
    toast.success(`已删除特效「${target.name}」`)
    emit('deleted', target.id)
    emit('update:modelValue', false)
  } catch (caught) {
    const reason = caught instanceof Error ? caught.message : '删除特效失败'
    deleteError.value = reason
    toast.error(reason)
  } finally {
    deleting.value = false
  }
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    title="删除特效"
    width="34rem"
    @update:model-value="close"
  >
    <div v-if="plugin !== null" class="flex flex-col gap-3">
      <div v-if="loadingRefs" class="flex items-center gap-2 py-2">
        <DtSpinner :size="16" />
        <span class="text-xs text-text-secondary">
          正在核查「{{ plugin.name }}」的模型占用情况…
        </span>
      </div>

      <div v-else-if="refsError !== ''" class="flex flex-col gap-2">
        <DtNotice intent="danger">{{ refsError }}</DtNotice>
        <div>
          <DtButton
            size="sm"
            variant="outline"
            intent="neutral"
            @click="loadReferences(plugin.id)"
          >
            重新检查
          </DtButton>
        </div>
      </div>

      <template v-else-if="isInUse">
        <p class="m-0 text-sm text-text-primary">
          特效「{{ plugin.name }}」当前正在被以下模型使用，无法直接删除：
        </p>

        <ul v-if="refs.length > 0" class="dt-delete-refs">
          <li
            v-for="item in refs"
            :key="item.effectId"
            class="dt-delete-refs__item"
          >
            <div class="dt-delete-refs__info">
              <span
                class="truncate text-sm font-medium text-text-primary"
                :title="item.assetName"
              >
                {{ item.assetName }}
              </span>
              <span
                class="truncate text-xs text-text-secondary"
                :title="item.effectName"
              >
                特效方案：{{ item.effectName }}
              </span>
            </div>
            <DtButton
              size="xs"
              variant="soft"
              @click="onViewModel(item.assetId)"
            >
              查看模型
            </DtButton>
          </li>
        </ul>

        <DtNotice intent="warning">
          请先从上方模型的特效方案中移除此插件，再执行删除
        </DtNotice>
      </template>

      <p v-else class="m-0 text-sm text-text-primary">
        确认永久删除特效「{{
          plugin.name
        }}」（含全部历史版本与资源文件）？此操作不可撤销。
      </p>

      <DtNotice v-if="deleteError !== ''" intent="danger">
        {{ deleteError }}
      </DtNotice>
    </div>

    <template #footer>
      <DtButton
        variant="ghost"
        intent="neutral"
        :disabled="deleting"
        @click="close"
      >
        取消
      </DtButton>
      <DtButton
        intent="danger"
        :disabled="confirmDisabled"
        :loading="deleting"
        @click="confirmDelete"
      >
        确认删除
      </DtButton>
    </template>
  </DtModal>
</template>

<style scoped lang="scss">
.dt-delete-refs {
  display: flex;
  flex-direction: column;
  gap: 8px;
  max-height: 15rem;
  overflow-y: auto;
  margin: 0;
  padding: 0;
  list-style: none;

  &__item {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    padding: 8px 10px;
    border: 1px solid var(--border-subtle);
    border-radius: var(--radius-sm);
    background: var(--surface-sunken);
  }

  &__info {
    display: flex;
    flex-direction: column;
    min-width: 0;
    flex: 1;
  }
}
</style>
