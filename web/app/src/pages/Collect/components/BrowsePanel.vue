<script setup lang="ts">
/** @fileoverview 设备地址空间在线浏览面板，支持逐层展开、勾选变量并批量导入为点位。 */
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import type { CollectPointItemInput, CollectSource } from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import {
  DtButton,
  DtCard,
  DtNotice,
  DtPageState,
  DtTag,
  useToast,
  DtIconButton,
} from '@dt/ui'
import PageWarning from '@/components/layout/PageWarning.vue'

import PermGuard from '@/components/PermGuard.vue'
import { describeError } from '@/composables/useAsyncList'
import type { ImportDraft } from '../scripts/importDrafts'
import { toDrafts } from '../scripts/importDrafts'
import { importPoints } from '../scripts/pointImport'
import { loadRomanize } from '../scripts/romanize'
import { useBrowseTree } from '../scripts/useBrowseTree'
import { useBrowseTaken } from '../scripts/useBrowseTaken'
import BrowseTreeViewport from './BrowseTreeViewport.vue'
import ImportNodesDialog from './ImportNodesDialog.vue'

const props = defineProps<{ source: CollectSource }>()
const emit = defineEmits<{ imported: [count: number] }>()

const toast = useToast()
const busy = ref(false)
const importOpen = ref(false)
const pending = ref<ImportDraft[]>([])
let active = true
onUnmounted(() => {
  active = false
})

const {
  addresses: takenAddresses,
  codes: takenCodes,
  error: takenError,
  load: loadTaken,
} = useBrowseTaken(() => props.source.id)

const tree = useBrowseTree(() => props.source.id, takenAddresses)

const isOffline = computed(() => props.source.runtime.state !== 'online')
const hasSelection = computed(() => tree.selectedCount.value > 0)
const takenErrorMessage = computed(
  () =>
    `已有点位列表加载失败（${takenError.value ?? ''}），无法准确标记已建点位或检查重复编码，导入功能暂不可用。`,
)

/**
 * 切换指定节点的勾选状态并提示未完全选中的原因。
 * @param address 目标节点寻址串
 */
async function toggle(address: string): Promise<void> {
  const outcome = await tree.toggle(address)
  if (outcome.isSkipped) return
  if (outcome.error !== null) {
    toast.error(outcome.error)
    return
  }
  if (!outcome.isWhole) {
    toast.warning(
      '当前节点的浏览结果已达到数量或时间上限。已选中' +
        '本次返回的点位，可点击「加载更多点位」继续浏览。',
    )
    return
  }
  if (outcome.changed > 0) return
  toast.info(
    outcome.total === 0 ? '当前节点下无可选点位' : '当前节点下的点位均已创建',
  )
}

/** 生成已选节点的导入草稿并打开导入确认弹窗。 */
async function openImport(): Promise<void> {
  if (tree.selectedCount.value === 0 || busy.value || takenError.value !== null)
    return
  const sourceId = props.source.id
  busy.value = true
  try {
    const romanize = await loadRomanize()
    if (!active || props.source.id !== sourceId) return
    pending.value = toDrafts(
      [...tree.selected.value],
      tree.index.value,
      takenCodes.value,
      romanize,
    )
  } finally {
    busy.value = false
  }
  if (!active || props.source.id !== sourceId || pending.value.length === 0)
    return
  importOpen.value = true
}

/**
 * 保留失败批次对应的导入草稿与勾选状态以便重试。
 * @param items 本次提交的全部点位
 * @param failedCodes 失败批次中的点位编码集合
 */
function keepFailed(
  items: readonly CollectPointItemInput[],
  failedCodes: ReadonlySet<string>,
): void {
  const byAddress = new Map(pending.value.map((one) => [one.address, one]))
  const failed = items.filter((item) => failedCodes.has(item.code))
  pending.value = failed.map((item) => ({
    address: item.address,
    name: item.name,
    fieldType: byAddress.get(item.address)?.fieldType ?? null,
    code: item.code,
  }))
  tree.selected.value = new Set(failed.map((item) => item.address))
}

/**
 * 提交批量导入，全部成功后清空选择并关闭弹窗，部分失败时保留失败批次。
 * @param items 待导入的点位列表
 */
async function doImport(items: CollectPointItemInput[]): Promise<void> {
  if (busy.value) return
  const sourceId = props.source.id
  busy.value = true
  try {
    const outcome = await importPoints(sourceId, items)
    if (!active || props.source.id !== sourceId) return
    if (outcome.created > 0) {
      if (outcome.failures.length === 0) {
        importOpen.value = false
        tree.clear()
      } else
        keepFailed(items, new Set(outcome.failures.flatMap((f) => f.codes)))
      await loadTaken()
      if (!active || props.source.id !== sourceId) return
      emit('imported', outcome.created)
    }
    for (const failure of outcome.failures) {
      toast.error(`第 ${failure.batch} 批没进去：${failure.message}`)
    }
    if (outcome.unverified > 0) {
      toast.warning(`${outcome.unverified} 条寻址串尚未经现场验证`)
    }
  } catch (caught) {
    if (active && props.source.id === sourceId) {
      toast.error(describeError(caught))
    }
  } finally {
    busy.value = false
  }
}

watch(
  () => props.source.id,
  () => {
    importOpen.value = false
    pending.value = []
    tree.clear()
    void tree.loadRoot()
    void loadTaken()
  },
)

onMounted(() => {
  void tree.loadRoot()
  void loadTaken()
})
</script>

<template>
  <DtCard icon="network" title="在线浏览" class="flex min-h-0 flex-col">
    <template #actions>
      <DtTag v-if="hasSelection" size="sm" intent="info">
        已选 {{ tree.selectedCount.value }}
      </DtTag>
      <DtIconButton
        variant="ghost"
        size="sm"
        :loading="tree.loading.value"
        intent="neutral"
        icon="refresh-cw"
        label="刷新"
        @click="tree.loadRoot"
      />
      <PermGuard :codes="[PERMISSION_CODES.collectManage]">
        <DtButton
          size="sm"
          icon="download"
          :disabled="tree.selectedCount.value === 0 || takenError !== null"
          :loading="busy"
          @click="openImport"
        >
          导入选中 ({{ tree.selectedCount.value }})
        </DtButton>
      </PermGuard>
    </template>

    <div class="flex min-h-0 flex-1 flex-col gap-3">
      <PageWarning
        v-if="isOffline"
        title="地址空间暂不可用"
        message="当前数据源未在采集，可能无法读取地址空间。请先确认连接状态，再核对设备点位。"
      />

      <DtNotice v-if="takenError" intent="danger" icon="alert-triangle">
        {{ takenErrorMessage }}
        <DtButton variant="ghost" size="sm" @click="loadTaken">重试</DtButton>
      </DtNotice>

      <DtNotice
        v-if="tree.error.value && tree.roots.value.length > 0"
        intent="danger"
      >
        {{ tree.error.value }}
      </DtNotice>

      <div class="flex min-h-0 flex-1 flex-col justify-center">
        <DtPageState
          :loading="tree.loading.value"
          :error="tree.roots.value.length === 0 ? tree.error.value : null"
          :empty="
            !tree.loading.value &&
            tree.error.value === null &&
            tree.roots.value.length === 0 &&
            tree.nextToken.value === null
          "
          empty-title="未发现可浏览节点"
          empty-hint="请先连接设备并执行连通性测试，再浏览地址空间。"
          @retry="tree.loadRoot"
        >
          <BrowseTreeViewport
            :roots="tree.roots.value"
            :next-token="tree.nextToken.value"
            :loading-more="tree.loadingMore.value"
            :states="tree.states"
            :taken="takenAddresses"
            @expand="tree.expand"
            @toggle="toggle"
            @load-more="tree.loadMore"
          />
        </DtPageState>
      </div>
    </div>

    <ImportNodesDialog
      v-model="importOpen"
      :drafts="pending"
      :taken-codes="takenCodes"
      :loading="busy"
      @confirm="doImport"
    />
  </DtCard>
</template>
