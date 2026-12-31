<script setup lang="ts">
/** @fileoverview 大屏公开分享弹窗，支持发布、撤回公开链接与复制地址。 */

import { computed, onUnmounted, ref, watch } from 'vue'
import {
  DtButton,
  DtInput,
  DtModal,
  DtNotice,
  useConfirm,
  useToast,
  DtIconButton,
} from '@dt/ui'

import type { DashboardPublication } from '@dt/contracts'

import {
  getDashboardPublication,
  publishDashboard,
  unpublishDashboard,
} from '@/api/dashboardShare'
import type { UnpublishedJumpTarget } from '@/api/dashboardShareWire'
import type { DashboardSummary } from '@/api/dashboardWire'
import { useRacedFetch } from '@/composables/useRacedFetch'
import { copyText } from '@/utils/clipboard'

const props = defineProps<{
  open: boolean
  dashboard: DashboardSummary | null
}>()

const emit = defineEmits<{
  'update:open': [open: boolean]
  updated: [payload: DashboardPublication]
}>()

const confirm = useConfirm()
const toast = useToast()

const isPublic = ref(false)
const token = ref<string | null>(null)
const unpublishedTargets = ref<UnpublishedJumpTarget[]>([])
const loading = ref(false)
const busy = ref(false)
const raced = useRacedFetch()

const link = computed(() =>
  token.value === null
    ? ''
    : `${location.origin}${import.meta.env.BASE_URL}public/${token.value}`,
)

/**
 * 获取指定大屏的当前发布状态与公开链接。
 * @param dashboardId 大屏标识
 * @param shouldUpdateLink 是否同步更新当前显示的发布状态与链接
 */
async function loadPublication(
  dashboardId: string,
  shouldUpdateLink = true,
): Promise<void> {
  loading.value = shouldUpdateLink
  await raced.run((signal) => getDashboardPublication(dashboardId, signal), {
    ok: (publication) => {
      unpublishedTargets.value = publication.unpublishedTargets
      if (shouldUpdateLink) {
        isPublic.value = publication.isPublic
        token.value = publication.publicToken
      }
    },
    fail: () => undefined,
    settled: () => {
      loading.value = false
    },
  })
}

watch(
  [() => props.open, () => props.dashboard?.id],
  ([open]) => {
    const target = props.dashboard
    raced.cancel()
    unpublishedTargets.value = []
    if (!open || target === null) return
    isPublic.value = target.isPublic
    token.value = null
    void loadPublication(target.id)
  },
  { immediate: true },
)

onUnmounted(() => {
  raced.cancel()
})

/** 进入发布或撤回的提交状态。 */
function beginWrite(): void {
  raced.cancel()
  loading.value = false
  busy.value = true
}

/**
 * 判断弹窗是否仍处于打开状态且指向指定大屏。
 * @param target 待核对的大屏摘要
 */
function stillTargets(target: DashboardSummary): boolean {
  return props.open && props.dashboard?.id === target.id
}

/**
 * 同步最新的发布结果并通知父级。
 * @param result 发布或撤回接口返回结果
 */
function absorb(result: DashboardPublication): void {
  if (props.open && props.dashboard?.id === result.dashboardId) {
    isPublic.value = result.isPublic
    token.value = result.publicToken
    void loadPublication(result.dashboardId, false)
  }
  emit('updated', result)
}

/**
 * 提取异常的可读错误说明。
 * @param caught 捕获的异常对象
 * @param fallback 默认提示文案
 */
function reason(caught: unknown, fallback: string): string {
  return caught instanceof Error ? caught.message : fallback
}

/** 发布或重新发布当前大屏的公开链接。 */
async function publish(): Promise<void> {
  const target = props.dashboard
  if (target === null || busy.value) return
  if (
    isPublic.value &&
    !(await confirm.ask({
      title: '重新发布公开链接',
      message:
        '重新发布将生成新的公开链接，原链接立即失效。请将新链接提供给需要访问的用户。',
      confirmText: '重新发布',
      danger: true,
    }))
  ) {
    return
  }
  if (!stillTargets(target)) return
  beginWrite()
  try {
    absorb(await publishDashboard(target.id))
    toast.success('已生成公开链接')
  } catch (caught) {
    toast.error(reason(caught, '发布失败'))
  } finally {
    busy.value = false
  }
}

/** 撤回当前大屏的公开链接。 */
async function unpublish(): Promise<void> {
  const target = props.dashboard
  if (target === null || busy.value) return
  const agreed = await confirm.ask({
    title: '撤回公开链接',
    message: '撤回后，当前链接立即失效。再次发布将生成新链接，原链接无法恢复。',
    confirmText: '撤回',
    danger: true,
  })
  if (!agreed || !stillTargets(target)) return
  beginWrite()
  try {
    absorb(await unpublishDashboard(target.id))
    toast.success('已撤回公开分享，原链接已失效')
  } catch (caught) {
    toast.error(reason(caught, '撤回失败'))
  } finally {
    busy.value = false
  }
}

/** 将当前公开链接复制到剪贴板。 */
async function copyLink(): Promise<void> {
  if (link.value === '') return
  if (await copyText(link.value)) toast.success('链接已复制')
  else toast.error('复制失败，请手动选中链接复制')
}
</script>

<template>
  <DtModal
    :model-value="open"
    title="公开分享"
    :description="dashboard?.name"
    width="38rem"
    :close-on-backdrop="!busy"
    @update:model-value="
      (nextOpen) => {
        if (!busy) emit('update:open', nextOpen)
      }
    "
  >
    <div class="flex flex-col gap-4">
      <DtNotice v-if="isPublic" intent="success" icon="share">
        当前大屏已公开。任何获得链接的人均可免登录查看，访问权限为只读。
        公开页面支持<strong>实时</strong>读数。
        访问者还可通过页面联动跳转至已公开的目标大屏。
      </DtNotice>
      <DtNotice v-else icon="circle-question">
        当前大屏尚未公开。发布后，持有链接的人可免登录查看。可随时撤回公开分享。
      </DtNotice>

      <DtNotice
        v-if="unpublishedTargets.length > 0"
        intent="warning"
        icon="alert-triangle"
      >
        <strong>跳转目标尚未发布</strong>
        <p>以下目标大屏发布后，访问者才能通过当前页面跳转。</p>
        <ul class="list-disc ps-5">
          <li v-for="target in unpublishedTargets" :key="target.dashboardId">
            {{ target.projectName }} / {{ target.name }}
          </li>
        </ul>
      </DtNotice>

      <DtInput
        v-if="isPublic && link !== ''"
        :model-value="link"
        label="公开链接"
        readonly
      />
      <DtNotice v-else-if="isPublic && loading" icon="circle-question">
        正在获取当前大屏的公开链接…
      </DtNotice>
      <DtNotice v-else-if="isPublic" intent="warning" icon="alert-triangle">
        当前公开链接加载失败。请重新打开窗口，或选择「重新发布」获取新链接。
      </DtNotice>

      <DtNotice intent="info" icon="circle-question">
        若本大屏包含「报告展示」模块，匿名公开访问时不会展示私有报告内容（受保护大屏登录后正常显示）。
      </DtNotice>

      <DtNotice intent="warning" icon="alert-triangle">
        重新发布会生成新的公开链接，原链接将立即失效。
      </DtNotice>
    </div>

    <template #footer>
      <template v-if="isPublic">
        <DtButton
          variant="ghost"
          intent="danger"
          icon="close"
          :disabled="busy"
          @click="unpublish"
        >
          撤回公开
        </DtButton>
        <DtButton
          variant="outline"
          icon="refresh-cw"
          :loading="busy"
          @click="publish"
        >
          重新发布
        </DtButton>
        <DtIconButton
          :disabled="busy || link === ''"
          variant="solid"
          intent="primary"
          icon="copy"
          label="复制链接"
          @click="copyLink"
        />
      </template>
      <template v-else>
        <DtButton
          variant="ghost"
          intent="neutral"
          :disabled="busy"
          @click="
            () => {
              if (!busy) emit('update:open', false)
            }
          "
        >
          取消
        </DtButton>
        <DtButton icon="share" :loading="busy" @click="publish">
          发布并生成链接
        </DtButton>
      </template>
    </template>
  </DtModal>
</template>
