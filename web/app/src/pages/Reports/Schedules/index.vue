<script setup lang="ts">
/** @fileoverview 报告定时生成规则管理与运行状态页面。 */
import { computed, onMounted, onBeforeUnmount, ref } from 'vue'
import { RouterLink } from 'vue-router'
import {
  DtButton,
  DtDataView,
  DtInput,
  DtModal,
  DtNotice,
  DtSelect,
  DtTag,
  useConfirm,
  useToast,
  DtIconButton,
} from '@dt/ui'
import { PERMISSION_CODES } from '@dt/contracts'
import type {
  DtDataColumn,
  ReportSchedule,
  ReportTemplateSummary,
} from '@dt/contracts'
import * as api from '@/api/reports'
import { AppShell, PageWarning } from '@/components/layout'
import PermGuard from '@/components/PermGuard.vue'
import { useAsyncList, describeError } from '@/composables/useAsyncList'
import { useViewMode } from '@/composables/useViewMode'
import { granularityLabel } from '../scripts/reportDocument'
import { useAuthStore } from '@/stores/auth'
import { useFormDirty } from '@/composables/useFormDirty'
import { useRacedFetch } from '@/composables/useRacedFetch'
import ImportDialog from '../Templates/components/ImportDialog.vue'
import CreateTemplateDialog from '../Templates/components/CreateTemplateDialog.vue'
import { firstScheduleHint } from './scripts/firstScheduleHint'
import EditScheduleDialog from './components/EditScheduleDialog.vue'
import {
  emptyScheduleErrors,
  validateScheduleFields,
} from './scripts/scheduleForm'

// 定时规则表格列定义
const COLUMNS: readonly DtDataColumn[] = [
  { key: 'name', label: '规则名称', card: 'title' },
  { key: 'template', label: '报告模板' },
  { key: 'granularity', label: '周期', width: '5.5rem' },
  { key: 'delay', label: '期末延迟', width: '6.5rem' },
  { key: 'enabled', label: '状态', width: '6rem' },
  { key: 'last', label: '已生成至', width: '7.5rem' },
  {
    key: 'actions',
    label: '操作',
    width: '8.5rem',
    align: 'right',
    card: 'actions',
  },
]
const list = useAsyncList<ReportSchedule>((query) =>
  api.listReportSchedules(query.page, query.size),
)
const view = useViewMode('report-schedules')
const auth = useAuthStore()
const canManage = computed(() => auth.can([PERMISSION_CODES.reportManage]))
const canSchedule = computed(() => auth.can([PERMISSION_CODES.reportSchedule]))
const templateRequest = useRacedFetch()
const loadingTemplates = ref(true)
const templateError = ref('')
const timezone = ref('')
const templateDialog = ref(false)
const importDialog = ref(false)
const runtime = ref<boolean | null>(null)
const isOpen = ref(false)
const isCreating = ref(false)
const createError = ref('')
const fieldErrors = ref(emptyScheduleErrors())
const editing = ref<ReportSchedule | null>(null)
const isEditOpen = ref(false)
const name = ref('')
const templateId = ref('')
const delay = ref('24')
const createDirty = useFormDirty([name, templateId, delay], () => isOpen.value)
const templates = ref<ReportTemplateSummary[]>([])
const error = ref('')
const busyIds = ref<string[]>([])
const confirm = useConfirm()
const toast = useToast()
const CREATE_LABEL = '新建规则' // 新建规则按钮文案
const options = computed(() =>
  templates.value
    .filter((row) => row.is_enabled)
    .map((row) => ({ value: row.id, label: row.name })),
)
/** 新建规则时选中的报告模板。 */
const pickedTemplate = computed(() =>
  templates.value.find((row) => row.id === templateId.value),
)
/**
 * 根据模板标识查找模板显示名称。
 * @param id 模板标识
 */
function templateName(id: string): string {
  return templates.value.find((row) => row.id === id)?.name ?? '—'
}
onMounted(() => {
  void list.reload()
  void loadRuntime()
  void loadTemplates()
})
/** 加载定时生成服务开关与业务时区配置。 */
async function loadRuntime(): Promise<void> {
  try {
    const settings = await api.reportRuntime()
    runtime.value = settings.is_schedule_enabled
    timezone.value = settings.timezone
  } catch (caught) {
    error.value = describeError(caught)
  }
}
/** 加载可供规则选用的报告模板目录。 */
async function loadTemplates(): Promise<void> {
  loadingTemplates.value = true
  templateError.value = ''
  await templateRequest.run(() => api.listReportChoices(), {
    ok: (items) => {
      templates.value = items
    },
    fail: (caught) => {
      templateError.value = describeError(caught)
    },
    settled: () => {
      loadingTemplates.value = false
    },
  })
}
onBeforeUnmount(templateRequest.cancel)
const activeCount = computed(
  () => list.items.value.filter((item) => item.is_enabled).length,
)
const ready = computed(
  () =>
    !loadingTemplates.value && !templateError.value && options.value.length > 0,
)
const timeHint = computed(() =>
  pickedTemplate.value
    ? firstScheduleHint(
        pickedTemplate.value.granularity,
        delay.value,
        timezone.value,
      )
    : '',
)
/**
 * 登记新建或导入的模板并在具备权限时打开建规则弹窗。
 * @param template 新建或导入得到的模板摘要
 */
function selectCreated(template: ReportTemplateSummary): void {
  templates.value = [
    template,
    ...templates.value.filter((item) => item.id !== template.id),
  ]
  const wasOpen = isOpen.value
  templateDialog.value = false
  importDialog.value = false
  if (canSchedule.value && template.is_enabled) {
    if (!wasOpen) openCreate()
    templateId.value = template.id
    return
  }
  templateId.value = ''
}
/** 校验表单并创建定时生成规则。 */
async function create(): Promise<void> {
  const template = templates.value.find((row) => row.id === templateId.value)
  if (isCreating.value || !template?.is_enabled || !ready.value) return
  const checked = validateScheduleFields(name.value, delay.value)
  fieldErrors.value = checked.errors
  createError.value = ''
  if (!checked.fields) return
  isCreating.value = true
  try {
    await api.createReportSchedule({
      template_id: template.id,
      ...checked.fields,
      granularity: template.granularity,
      is_enabled: true,
    })
    isOpen.value = false
    name.value = ''
    templateId.value = ''
    delay.value = '24'
    toast.success('定时规则已创建')
    await list.reload()
  } catch (caught) {
    createError.value = describeError(caught)
  } finally {
    isCreating.value = false
  }
}
/** 重置表单与错误状态并打开新建规则弹窗。 */
function openCreate(): void {
  name.value = ''
  templateId.value = ''
  delay.value = '24'
  createError.value = ''
  fieldErrors.value = emptyScheduleErrors()
  isOpen.value = true
}
/**
 * 打开指定定时规则的编辑弹窗。
 * @param row 目标定时规则
 */
function openEdit(row: ReportSchedule): void {
  if (busyIds.value.includes(row.id)) return
  editing.value = row
  isEditOpen.value = true
}
/**
 * 标记规则进入处理中状态，若已在处理则返回 false。
 * @param id 规则标识
 */
function beginAction(id: string): boolean {
  if (busyIds.value.includes(id)) return false
  busyIds.value = [...busyIds.value, id]
  error.value = ''
  return true
}
/**
 * 解除指定规则的处理中状态标记。
 * @param id 规则标识
 */
function finishAction(id: string): void {
  busyIds.value = busyIds.value.filter((busyId) => busyId !== id)
}
/**
 * 切换指定定时规则的启用状态，停用前请求二次确认。
 * @param row 目标定时规则
 */
async function toggle(row: ReportSchedule): Promise<void> {
  if (!beginAction(row.id)) return
  try {
    if (
      row.is_enabled &&
      !(await confirm.ask({
        title: '停用定时规则',
        message: `停用定时规则「${row.name}」后，系统将不再按周期自动生成报告。可随时重新启用。`,
        confirmText: '停用',
        danger: true,
      }))
    )
      return
    await api.saveReportSchedule(row.id, {
      name: row.name,
      granularity: row.granularity,
      delay_hours: row.delay_hours,
      is_enabled: !row.is_enabled,
      expected_version: row.row_version,
    })
    toast.success(row.is_enabled ? '定时规则已停用' : '定时规则已启用')
    await list.reload()
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    finishAction(row.id)
  }
}
/**
 * 确认后删除指定定时规则并刷新列表。
 * @param row 目标定时规则
 */
async function remove(row: ReportSchedule): Promise<void> {
  if (!beginAction(row.id)) return
  try {
    if (
      !(await confirm.ask({
        title: '删除定时规则',
        message: `将删除定时规则「${row.name}」，删除后规则无法恢复。已有生成历史的规则请停用。`,
        confirmText: '删除',
        danger: true,
      }))
    )
      return
    await api.deleteReportSchedule(row.id)
    toast.success('定时规则已删除')
    await list.reload()
  } catch (caught) {
    error.value = describeError(caught)
  } finally {
    finishAction(row.id)
  }
}
</script>
<template>
  <AppShell
    title="报告定时规则"
    back-to="/reports"
    subtitle="报告期结束后延迟生成，等待台账数据齐备"
  >
    <template #actions>
      <DtIconButton
        variant="ghost"
        size="sm"
        intent="neutral"
        :loading="list.loading.value"
        icon="refresh-cw"
        label="刷新"
        @click="list.reload"
      />
      <PermGuard :codes="[PERMISSION_CODES.reportSchedule]">
        <DtButton
          v-if="ready"
          size="sm"
          icon="plus"
          :disabled="isCreating"
          @click="openCreate"
        >
          {{ CREATE_LABEL }}
        </DtButton>
      </PermGuard>
    </template>
    <div class="flex h-full min-h-0 flex-col gap-4">
      <PageWarning
        v-if="runtime === false"
        title="定时生成已暂停"
        message="定时生成总开关已关闭。规则会保存，开启后才自动运行。"
      />
      <DtNotice v-if="runtime === true" intent="info">
        定时生成服务已启用。<span
          v-if="!list.loading.value && !list.error.value"
        >
          共 {{ list.total.value }} 条规则，本页启用 {{ activeCount }} 条。
        </span>
      </DtNotice>
      <DtNotice v-if="error" intent="danger">
        {{ error }}
      </DtNotice>
      <DtNotice v-if="loadingTemplates" intent="info">
        正在读取报告模板…
      </DtNotice>
      <DtNotice v-else-if="templateError" intent="danger"
        >模板加载失败。{{ templateError }}
        <DtButton size="sm" @click="loadTemplates">重试</DtButton></DtNotice
      >
      <div
        v-else-if="!ready"
        class="flex flex-wrap items-center gap-3 rounded border border-border-subtle p-3 text-sm"
      >
        <span>
          {{
            templates.length ? '没有已启用的模板' : '还没有报告模板'
          }}，请先准备可用模板。
        </span>
        <template v-if="canManage && canSchedule">
          <DtButton size="sm" icon="plus" @click="templateDialog = true">
            新建模板
          </DtButton>
          <DtButton
            size="sm"
            icon="upload"
            variant="outline"
            @click="importDialog = true"
          >
            导入 Word
          </DtButton>
        </template>
        <span v-else>请联系管理员配置模板和定时规则。</span>
      </div>
      <DtDataView
        v-model:view="view"
        class="min-h-0 flex-1"
        :columns="COLUMNS"
        :layout="{ fixedLayout: true, minWidth: '56rem' }"
        :rows="list.items.value"
        :loading="list.loading.value"
        :error="list.error.value"
        :pagination="list.pager.value"
        :empty="{
          title: '暂无定时规则',
          hint: '配置完成后，系统会在报告期结束并等待指定小时数后自动生成。',
        }"
        @update:page="list.goToPage"
        @update:size="list.setSize"
        @retry="list.reload"
      >
        <template #summary>
          共 {{ list.total.value }} 条规则 · 本页
          {{ list.items.value.length }} 条
        </template>
        <template #cell-name="{ row }">
          <span class="block truncate" :title="row.name">{{ row.name }}</span>
        </template>
        <template #cell-template="{ row }">
          <span class="block truncate" :title="templateName(row.template_id)">{{
            templateName(row.template_id)
          }}</span>
        </template>
        <template #cell-granularity="{ row }">
          <DtTag intent="info">{{ granularityLabel(row.granularity) }}</DtTag>
        </template>
        <template #cell-delay="{ row }">{{ row.delay_hours }} 小时</template>
        <template #cell-enabled="{ row }">
          <DtTag :intent="row.is_enabled ? 'success' : 'neutral'">
            {{ row.is_enabled ? '已启用' : '已停用' }}
          </DtTag>
        </template>
        <template #cell-last="{ row }">
          <RouterLink
            v-if="row.last_run_period"
            class="text-accent-on-surface underline"
            :aria-label="`查看 ${row.name} 对应模板的生成记录`"
            :to="{
              path: '/reports/renders',
              query: { template: row.template_id },
            }"
          >
            {{ row.last_run_period }}
          </RouterLink>
          <span v-else>尚未生成</span>
        </template>
        <template #cell-actions="{ row }">
          <PermGuard :codes="[PERMISSION_CODES.reportSchedule]">
            <div class="flex items-center justify-end gap-1">
              <DtIconButton
                size="sm"
                variant="ghost"
                :disabled="busyIds.includes(row.id)"
                intent="primary"
                icon="pencil"
                label="编辑"
                @click="openEdit(row)"
              />
              <DtIconButton
                size="sm"
                variant="ghost"
                intent="primary"
                :icon="row.is_enabled ? 'toggle-left' : 'toggle-right'"
                :label="row.is_enabled ? '停用' : '启用'"
                :disabled="busyIds.includes(row.id)"
                @click="toggle(row)"
              />
              <DtIconButton
                size="sm"
                variant="ghost"
                intent="danger"
                :disabled="busyIds.includes(row.id)"
                icon="trash"
                label="删除"
                @click="remove(row)"
              />
            </div>
          </PermGuard>
        </template>
      </DtDataView>
    </div>
    <template v-if="canManage && canSchedule">
      <CreateTemplateDialog
        v-model="templateDialog"
        for-schedule
        @created="selectCreated"
      />
      <ImportDialog v-model="importDialog" @created="selectCreated" />
    </template>
    <DtModal
      :model-value="isOpen && !templateDialog && !importDialog && canSchedule"
      title="新建定时规则"
      width="44rem"
      :dirty="createDirty.isDirty.value"
      :prevent-close="isCreating"
      @update:model-value="!isCreating && (isOpen = $event)"
    >
      <div class="dt-form-grid">
        <DtNotice v-if="createError" intent="danger">{{
          createError
        }}</DtNotice>
        <DtInput
          v-model="name"
          label="规则名称"
          size="sm"
          :disabled="isCreating"
          :error="fieldErrors.name"
        />
        <DtInput
          v-model="delay"
          label="期末延迟小时数"
          size="sm"
          hint="0～720 的整数；24 表示报告期结束后等待一天"
          :disabled="isCreating"
          :error="fieldErrors.delayHours"
          inputmode="numeric"
        />
        <DtSelect
          v-model="templateId"
          :options="options"
          label="报告模板"
          class="dt-form-grid__wide"
          size="sm"
          :disabled="isCreating"
          :hint="
            pickedTemplate
              ? `周期随模板：${granularityLabel(pickedTemplate.granularity)}`
              : undefined
          "
        >
          <template v-if="canManage" #actions>
            <DtButton
              size="sm"
              variant="outline"
              intent="neutral"
              :disabled="isCreating"
              icon="plus"
              @click="templateDialog = true"
            >
              新建模板
            </DtButton>
            <DtButton
              size="sm"
              variant="outline"
              intent="neutral"
              :disabled="isCreating"
              icon="upload"
              @click="importDialog = true"
            >
              导入 Word
            </DtButton>
          </template>
        </DtSelect>
        <p
          v-if="timeHint"
          class="dt-form-grid__wide m-0 text-xs text-text-secondary"
        >
          {{ timeHint }}
          {{ runtime === false ? '服务已关闭，开启后才会调度。' : '' }}
        </p>
      </div>
      <template #footer>
        <DtButton
          variant="ghost"
          intent="neutral"
          :disabled="isCreating"
          @click="isOpen = false"
        >
          取消
        </DtButton>
        <DtButton
          :disabled="!name || !templateId"
          :loading="isCreating"
          icon="plus"
          @click="create"
        >
          创建规则
        </DtButton>
      </template>
    </DtModal>
    <EditScheduleDialog
      v-model="isEditOpen"
      :record="editing"
      :templates="templates"
      @saved="list.reload"
    />
  </AppShell>
</template>
