<script setup lang="ts">
/** @fileoverview 在创建弹窗中查找、选择和删除已保存的工作流模板。 */
import type { ModelingTemplate } from '@dt/contracts'
import {
  DtIconButton,
  DtEmpty,
  DtInput,
  DtNotice,
  DtPagination,
  DtSpinner,
  useConfirm,
  useToast,
} from '@dt/ui'
import { onBeforeUnmount, onDeactivated, onMounted, ref } from 'vue'
import { deleteTemplate, listTemplates } from '@/api/modelingTemplates'
import { describeError, useAsyncList } from '@/composables/useAsyncList'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { reloadModelingPage } from '../../scripts/reloadModelingPage'
import {
  savedTemplateKey,
  type WorkflowTemplateChoice,
} from '../scripts/workflowTemplateChoice'
import SavedTemplateCard from './SavedTemplateCard.vue'

const props = defineProps<{ selectedKey: string; canManage?: boolean }>()
const emit = defineEmits<{
  select: [choice: WorkflowTemplateChoice]
  deleting: [isDeleting: boolean]
  deleted: [key: string]
}>()
const keyword = ref('')
const appliedKeyword = ref('')
const list = useAsyncList<ModelingTemplate>((query, signal) =>
  listTemplates({ ...query, q: appliedKeyword.value }, signal),
)
const confirmation = useConfirm()
const toast = useToast()
const deletion = useRacedFetch()
const isDeleting = ref(false)
let confirmationAnchor: HTMLElement | null = null

/** 按当前关键词重新查询模板列表。 */
async function search(): Promise<void> {
  if (isDeleting.value) return
  appliedKeyword.value = keyword.value.trim()
  await list.reloadFromFirstPage()
}

/**
 * 选中指定已启用的模板并通知父组件。
 * @param template 待选中的模板记录
 */
function select(template: ModelingTemplate): void {
  if (isDeleting.value || list.loading.value || !template.is_enabled) return
  emit('select', {
    key: savedTemplateKey(template.id),
    label: `${template.name} v${template.version}`,
  })
}

/** 取消当前组件发起的删除确认弹窗。 */
function cancelConfirmation(): void {
  if (confirmationAnchor && confirmation.anchor.value === confirmationAnchor)
    confirmation.resolve(false)
  confirmationAnchor = null
}

/**
 * 确认并删除指定的已保存模板。
 * @param template 待删除的模板记录
 * @param event 触发删除确认的点击事件
 */
async function remove(
  template: ModelingTemplate,
  event: MouseEvent,
): Promise<void> {
  if (
    !props.canManage ||
    isDeleting.value ||
    list.loading.value ||
    confirmationAnchor
  )
    return
  const trigger = event.currentTarget
  if (!(trigger instanceof HTMLElement)) return
  confirmationAnchor = trigger
  const accepted = await confirmation.ask(
    {
      title: '删除工作流模板',
      message: `删除“${template.name} v${template.version}”后无法恢复。已创建的工作流将保留。`,
      confirmText: '删除',
      danger: true,
    },
    trigger,
  )
  if (confirmationAnchor !== trigger) return
  confirmationAnchor = null
  if (!accepted || !props.canManage || !trigger.isConnected) return

  isDeleting.value = true
  emit('deleting', true)
  await deletion.run((signal) => deleteTemplate(template.id, signal), {
    ok: () => {
      list.items.value = list.items.value.filter(({ id }) => id !== template.id)
      emit('deleted', savedTemplateKey(template.id))
      toast.success('模板已删除')
      void reloadModelingPage(list)
    },
    fail: (caught) => toast.error(describeError(caught)),
    settled: () => {
      isDeleting.value = false
      emit('deleting', false)
    },
  })
}

onMounted(() => void list.reload())
onDeactivated(cancelConfirmation)
onBeforeUnmount(() => {
  cancelConfirmation()
  deletion.cancel()
})
</script>

<template>
  <section class="saved-template-picker" aria-label="已保存的工作流模板">
    <form @submit.prevent="void search()">
      <DtInput
        v-model="keyword"
        type="search"
        label="搜索已保存模板"
        placeholder="按模板名称或编码搜索"
        :disabled="isDeleting"
      >
        <template #actions>
          <DtIconButton
            icon="search"
            label="搜索"
            tooltip="搜索已保存模板"
            :disabled="isDeleting"
            @click="void search()"
          />
        </template>
      </DtInput>
    </form>
    <DtNotice v-if="list.error.value" intent="danger">
      {{ list.error.value }}
      <DtIconButton
        icon="refresh-cw"
        label="重试"
        tooltip="重新加载已保存模板"
        @click="void list.reload()"
      />
    </DtNotice>
    <DtSpinner v-if="list.loading.value" label="正在加载模板" />
    <div v-if="list.items.value.length" class="saved-template-picker__items">
      <SavedTemplateCard
        v-for="template in list.items.value"
        :key="template.id"
        :template="template"
        :is-selected="selectedKey === savedTemplateKey(template.id)"
        :is-disabled="isDeleting || list.loading.value"
        :can-manage="canManage === true"
        @select="select(template)"
        @remove="void remove(template, $event)"
      />
    </div>
    <DtEmpty
      v-else-if="!list.loading.value && !list.error.value"
      inline
      :title="appliedKeyword ? '没有匹配的已保存模板' : '还没有已保存模板'"
      :hint="
        appliedKeyword
          ? '请尝试其他模板名称或编码。'
          : '在工作流的更多操作中选择“保存为模板”，命名后即可在这里使用。'
      "
    />
    <DtPagination
      v-if="list.total.value > 0"
      :page="list.pager.value.page"
      :size="list.pager.value.size"
      :total="list.total.value"
      aria-label="已保存模板分页"
      :inert="isDeleting"
      @update:page="!isDeleting && void list.goToPage($event)"
      @update:size="!isDeleting && void list.setSize($event)"
    />
  </section>
</template>

<style scoped lang="scss">
.saved-template-picker {
  display: flex;
  flex-direction: column;
  gap: 1rem;
  &__items {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
  }
}
</style>
