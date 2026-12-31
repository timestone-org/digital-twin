/** @fileoverview OPC UA 实例列表页的创建、编辑、启停与删除操作编排。 */
import { useConfirm, useToast } from '@dt/ui'
import { ref, type Ref } from 'vue'
import type { OpcuaInstance } from '@dt/contracts'

import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'
import { useWorkspace, type Workspace } from '@/features/workspace/context'

import { pendingSummary } from '../../scripts/pendingFields'
import type { InstanceVerb } from '../../scripts/useInstanceActions'
import { useInstanceActions } from '../../scripts/useInstanceActions'

/** 实例写操作所需的依赖与共享状态。 */
interface Deps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  workspace: Workspace | null
  reload: () => Promise<void>
  formOpen: Ref<boolean>
  editing: Ref<OpcuaInstance | null>
  saving: Ref<boolean>
  removing: Ref<boolean>
}

/** 实例写操作对外暴露的状态与动作集合。 */
export interface InstanceOps {
  formOpen: Ref<boolean>
  editing: Ref<OpcuaInstance | null>
  /** 有创建或更新在途。 */
  saving: Ref<boolean>
  /** 有删除操作在途。 */
  removing: Ref<boolean>
  openCreate: () => void
  openEdit: (instance: OpcuaInstance) => void
  create: (input: Parameters<typeof opcua.createInstance>[0]) => Promise<void>
  update: (input: Parameters<typeof opcua.updateInstance>[1]) => Promise<void>
  act: (instance: OpcuaInstance, verb: InstanceVerb) => Promise<void>
  /** 有起停在途。 */
  acting: Ref<boolean>
  remove: (instance: OpcuaInstance) => Promise<void>
}

/**
 * 执行写操作并在失败时展示错误提示。
 * @param deps 共享依赖与状态
 * @param run 要执行的异步写操作
 */
async function guarded(deps: Deps, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (caught) {
    deps.toast.error(describeError(caught))
  }
}

/**
 * 在写操作成功后关闭弹窗、提示消息并刷新列表。
 * @param deps 共享依赖与状态
 * @param message 成功提示文案
 */
async function afterWrite(deps: Deps, message: string): Promise<void> {
  deps.formOpen.value = false
  deps.toast.success(message)
  await deps.reload()
}

/**
 * 创建新实例并刷新列表。
 * @param deps 共享依赖与状态
 * @param input 实例创建参数
 */
async function create(
  deps: Deps,
  input: Parameters<typeof opcua.createInstance>[0],
): Promise<void> {
  if (deps.saving.value) return
  deps.saving.value = true
  try {
    await guarded(deps, async () => {
      await opcua.createInstance(input)
      await afterWrite(deps, '实例已创建')
    })
  } finally {
    deps.saving.value = false
  }
}

/**
 * 更新当前编辑的实例并提示待重启生效字段。
 * @param deps 共享依赖与状态
 * @param input 实例更新参数
 */
async function update(
  deps: Deps,
  input: Parameters<typeof opcua.updateInstance>[1],
): Promise<void> {
  const target = deps.editing.value
  if (target === null || deps.saving.value) return
  deps.saving.value = true
  try {
    await guarded(deps, async () => {
      const saved = await opcua.updateInstance(target.id, input)
      await afterWrite(
        deps,
        saved.pending_fields.length > 0
          ? pendingSummary(saved.pending_fields)
          : '实例已保存',
      )
    })
  } finally {
    deps.saving.value = false
  }
}

/**
 * 确认后删除指定实例、驱逐已打开的详情页签并刷新列表。
 * @param deps 共享依赖与状态
 * @param instance 目标实例
 */
async function remove(deps: Deps, instance: OpcuaInstance): Promise<void> {
  if (deps.removing.value) return
  deps.removing.value = true
  try {
    const ok = await deps.confirm.ask({
      title: '删除实例',
      message:
        `删除实例「${instance.name}」将同时删除其 ${instance.node_count} 个节点、` +
        '接入凭据和信任证书，并释放占用的端口。此操作不可撤销。',
      confirmText: '删除',
      danger: true,
    })
    if (!ok) return
    await guarded(deps, async () => {
      await opcua.deleteInstance(instance.id)
      deps.workspace?.evict(
        (tab) => tab.route.params['instanceId'] === instance.id,
      )
      deps.toast.success('实例已删除')
      await deps.reload()
    })
  } finally {
    deps.removing.value = false
  }
}

/**
 * 提供实例列表页的创建、编辑、启停与删除操作。
 * @param reload 写操作成功后重新加载列表的回调
 */
export function useInstanceOps(reload: () => Promise<void>): InstanceOps {
  const formOpen = ref(false)
  const editing = ref<OpcuaInstance | null>(null)
  const saving = ref(false)
  const removing = ref(false)
  const deps: Deps = {
    toast: useToast(),
    confirm: useConfirm(),
    workspace: useWorkspace(),
    reload,
    formOpen,
    editing,
    saving,
    removing,
  }
  const actions = useInstanceActions(reload)
  return {
    formOpen,
    editing,
    saving,
    removing,
    openCreate: () => {
      editing.value = null
      formOpen.value = true
    },
    openEdit: (instance) => {
      editing.value = instance
      formOpen.value = true
    },
    create: (input) => create(deps, input),
    update: (input) => update(deps, input),
    act: actions.act,
    acting: actions.pending,
    remove: (instance) => remove(deps, instance),
  }
}
