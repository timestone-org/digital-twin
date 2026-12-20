<script setup lang="ts">
/** @fileoverview 知识库来源配置弹窗，提供来源列表查看、编辑、解绑与同步入口。 */
import { ref, shallowRef, watch } from 'vue'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtButton, DtModal, DtNotice, useConfirm } from '@dt/ui'
import type {
  KnowledgeBase,
  KnowledgeSource,
  PlatformSourceConfig,
} from '@/api/knowledge'
import PermGuard from '@/components/PermGuard.vue'
import KnowledgeSourceForm from './KnowledgeSourceForm.vue'
import KnowledgeSourceList from './KnowledgeSourceList.vue'
import { sourcePatch } from '../scripts/sourceMetadata'
import { useKnowledgeSources } from '../scripts/useKnowledgeSources'

const props = defineProps<{
  modelValue: boolean
  base: KnowledgeBase | null
  sourceKinds: readonly string[]
}>()
const emit = defineEmits<{ 'update:modelValue': [open: boolean]; synced: [] }>()
const page = useKnowledgeSources(
  () => props.base?.id ?? '',
  () => props.modelValue,
)
const formKey = ref(0)
const isDirty = ref(false)
const editing = shallowRef<KnowledgeSource>()
const confirm = useConfirm()
watch(
  [() => props.modelValue, () => props.base?.id],
  () => {
    page.cancel()
    editing.value = undefined
    isDirty.value = false
    formKey.value += 1
    if (props.modelValue) void page.reload()
  },
  { immediate: true },
)

/**
 * 请求切换弹窗开关状态，忙时不响应关闭。
 * @param open 目标开关状态
 */
function close(open: boolean): void {
  if (!page.isBusy.value) emit('update:modelValue', open)
}

/** 重置来源编辑表单与脏状态。 */
function resetForm(): void {
  editing.value = undefined
  isDirty.value = false
  formKey.value += 1
}

/**
 * 选中待编辑来源，存在未保存改动时先二次确认。
 * @param source 目标知识来源
 */
async function choose(source: KnowledgeSource): Promise<void> {
  if (
    isDirty.value &&
    !(await confirm.ask({
      title: '切换来源',
      message: '放弃当前表单中尚未保存的变更？',
      confirmText: '放弃变更',
    }))
  )
    return
  if (!props.modelValue || props.base?.id !== source.baseId) return
  editing.value = source
  isDirty.value = false
  formKey.value += 1
}

/**
 * 保存来源配置，按编辑态新增或更新来源。
 * @param name 来源名称
 * @param config 平台来源配置
 */
async function save(name: string, config: PlatformSourceConfig): Promise<void> {
  const source = editing.value
  if (source) {
    const changes = sourcePatch(source, name, config)
    if (Object.keys(changes).length === 0 || (await page.edit(source, changes)))
      resetForm()
  } else if (await page.add(name, config)) resetForm()
}

/**
 * 解绑指定来源并在命中当前编辑项时重置表单。
 * @param source 待解绑的知识来源
 */
async function detach(source: KnowledgeSource): Promise<void> {
  if ((await page.detach(source)) && editing.value?.id === source.id)
    resetForm()
}

/**
 * 手动触发来源同步并在成功后通知外层刷新。
 * @param source 待同步的知识来源
 */
async function sync(source: KnowledgeSource): Promise<void> {
  if (await page.sync(source)) emit('synced')
}
</script>

<template>
  <DtModal
    :model-value="modelValue"
    :title="`来源配置 · ${base?.name ?? ''}`"
    width="58rem"
    :dirty="isDirty"
    @update:model-value="close"
  >
    <DtNotice intent="warning"
      >系统按当前账号权限读取资料。同步完成后，拥有「知识库使用」权限的成员可检索已同步的资料。</DtNotice
    >
    <DtNotice
      v-if="page.error.value !== ''"
      class="mt-3 break-all"
      intent="danger"
      >{{ page.error.value }}</DtNotice
    >
    <DtNotice v-if="page.result.value !== ''" class="mt-3" intent="success">{{
      page.result.value
    }}</DtNotice>
    <div class="mt-4 grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-2">
      <KnowledgeSourceList
        :base-name="base?.name ?? ''"
        :sources="page.sources.value"
        :is-busy="page.isBusy.value"
        :is-loading="page.isLoading.value"
        @reload="page.reload"
        @sync="sync"
        @edit="choose"
        @detach="detach"
      />
      <PermGuard :codes="[PERMISSION_CODES.knowledgeManage]">
        <KnowledgeSourceForm
          v-if="modelValue && sourceKinds.includes('platform')"
          :key="formKey"
          :base-id="base?.id ?? ''"
          :source="editing"
          :is-busy="page.isBusy.value || page.isLoading.value"
          @submit="save"
          @cancel="resetForm"
          @dirty="isDirty = $event"
        />
        <DtNotice v-else intent="info"
          >当前部署未声明平台来源能力，不能添加。</DtNotice
        >
      </PermGuard>
    </div>
    <template #footer
      ><DtButton
        variant="ghost"
        :disabled="page.isBusy.value"
        @click="close(false)"
        >关闭</DtButton
      ></template
    >
  </DtModal>
</template>
