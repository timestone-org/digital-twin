/**
 * @fileoverview 实例上的写动作：建、改、起停、删。页面只管摆，编排收在这里。
 *
 * 起停与详情页共用 `useInstanceActions`（确认文案与在途守卫都在那里）。
 * ⚠ 改完要如实报「哪些字段没立刻生效」：端口一类的改动要重启才吃得到，报一句
 * 「已保存」会让人以为现在连的就是新端口。
 * ⚠ 每个动作都是模块级函数、只收一份 `deps`：写在 composable 里会让它涨成一个
 * 谁也不敢动的大函数，而这几件事彼此并不相关。
 */
import { useConfirm, useToast } from '@dt/ui'
import { ref, type Ref } from 'vue'
import type { OpcuaInstance } from '@dt/contracts'

import * as opcua from '@/api/opcua'
import { describeError } from '@/composables/useAsyncList'

import { pendingSummary } from '../../scripts/pendingFields'
import type { InstanceVerb } from '../../scripts/useInstanceActions'
import { useInstanceActions } from '../../scripts/useInstanceActions'

interface Deps {
  toast: ReturnType<typeof useToast>
  confirm: ReturnType<typeof useConfirm>
  reload: () => Promise<void>
  formOpen: Ref<boolean>
  editing: Ref<OpcuaInstance | null>
  saving: Ref<boolean>
}

export interface InstanceOps {
  formOpen: Ref<boolean>
  editing: Ref<OpcuaInstance | null>
  /** 有创建或更新在途。 */
  saving: Ref<boolean>
  openCreate: () => void
  openEdit: (instance: OpcuaInstance) => void
  create: (input: Parameters<typeof opcua.createInstance>[0]) => Promise<void>
  update: (input: Parameters<typeof opcua.updateInstance>[1]) => Promise<void>
  act: (instance: OpcuaInstance, verb: InstanceVerb) => Promise<void>
  /** 有起停在途。 */
  acting: Ref<boolean>
  remove: (instance: OpcuaInstance) => Promise<void>
}

/** 跑一次写动作，失败只吐一条原因——写失败不该把整页带走。 */
async function guarded(deps: Deps, run: () => Promise<void>): Promise<void> {
  try {
    await run()
  } catch (caught) {
    deps.toast.error(describeError(caught))
  }
}

async function afterWrite(deps: Deps, message: string): Promise<void> {
  deps.formOpen.value = false
  deps.toast.success(message)
  await deps.reload()
}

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

async function remove(deps: Deps, instance: OpcuaInstance): Promise<void> {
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
    deps.toast.success('实例已删除')
    await deps.reload()
  })
}

/**
 * 装上实例的写动作。
 * @param reload 写成功后重取列表
 */
export function useInstanceOps(reload: () => Promise<void>): InstanceOps {
  const formOpen = ref(false)
  const editing = ref<OpcuaInstance | null>(null)
  const saving = ref(false)
  const deps: Deps = {
    toast: useToast(),
    confirm: useConfirm(),
    reload,
    formOpen,
    editing,
    saving,
  }
  const actions = useInstanceActions(reload)
  return {
    formOpen,
    editing,
    saving,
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
