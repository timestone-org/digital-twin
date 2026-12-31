/** @fileoverview 提供数据源的启停、连通性测试、创建与更新操作。 */
import { ref, type Ref } from 'vue'
import type {
  CollectSource,
  CollectSourceCreateInput,
  CollectSourceUpdateInput,
} from '@dt/contracts'
import { useConfirm, useToast } from '@dt/ui'

import * as collect from '@/api/collect'
import { BizError } from '@/api/client'
import { describeError } from '@/composables/useAsyncList'

/** 数据源正在执行的操作类型。 */
export type SourceBusyAction = 'toggle' | 'test'

/** 数据源写操作上下文。 */
interface Ctx {
  onCertificateRequired: (() => void) | undefined
  confirm: ReturnType<typeof useConfirm>
  toast: ReturnType<typeof useToast>
  reload: () => Promise<void>
  busyId: Ref<string | null>
  busyAction: Ref<SourceBusyAction | null>
  formOpen: Ref<boolean>
  formSaving: Ref<boolean>
  formSource: Ref<CollectSource | null>
}

/** 数据源写操作对外暴露的状态与方法。 */
export interface SourceOps {
  /** 正在执行启停或测试的数据源 ID。 */
  busyId: Ref<string | null>
  /** 当前正在执行的操作类型。 */
  busyAction: Ref<SourceBusyAction | null>
  formOpen: Ref<boolean>
  formSaving: Ref<boolean>
  formSource: Ref<CollectSource | null>
  openCreate: () => void
  openEdit: (source: CollectSource) => void
  /** 切换数据源启用状态。 */
  setEnabled: (source: CollectSource, next: boolean) => Promise<void>
  test: (source: CollectSource) => Promise<void>
  create: (input: CollectSourceCreateInput) => Promise<string | null>
  update: (input: CollectSourceUpdateInput) => Promise<void>
}

/**
 * 弹出断开运行中数据源的危险操作二次确认。
 * @param ctx 写操作上下文
 * @param source 待断开数据源
 */
function confirmDisconnect(ctx: Ctx, source: CollectSource): Promise<boolean> {
  return ctx.confirm.ask({
    danger: true,
    title: '断开数据源',
    message: `断开「${source.name}」将停止该数据源下全部点位的实时采集与历史归档。`,
    confirmText: '断开',
  })
}

/**
 * 切换指定数据源的启用状态，断开前经危险操作二次确认。
 * @param ctx 写操作上下文
 * @param source 目标数据源
 * @param next 目标启用状态
 */
async function setEnabled(
  ctx: Ctx,
  source: CollectSource,
  next: boolean,
): Promise<void> {
  if (ctx.busyId.value === source.id) return
  if (!next) {
    if (!(await confirmDisconnect(ctx, source))) return
    if (ctx.busyId.value === source.id) return
  }
  ctx.busyId.value = source.id
  ctx.busyAction.value = 'toggle'
  try {
    await collect.updateSource(source.id, { is_enabled: next })
    ctx.toast.success(
      next
        ? `「${source.name}」已发起连接，采集器几秒内接手`
        : `「${source.name}」已请求停用，等待采集器断开连接`,
    )
    await ctx.reload()
  } catch (caught) {
    if (
      next &&
      source.protocol === 'opcua' &&
      caught instanceof BizError &&
      caught.code === 41118
    )
      ctx.onCertificateRequired?.()
    ctx.toast.error(describeError(caught))
  } finally {
    if (ctx.busyId.value === source.id) {
      ctx.busyId.value = null
      ctx.busyAction.value = null
    }
  }
}

/**
 * 执行数据源连通性测试。
 * @param ctx 写操作上下文
 * @param source 目标数据源
 */
async function test(ctx: Ctx, source: CollectSource): Promise<void> {
  if (ctx.busyId.value === source.id) return
  ctx.busyId.value = source.id
  ctx.busyAction.value = 'test'
  try {
    const result = await collect.testSource(source.id)
    if (result.is_reachable) ctx.toast.success(`「${source.name}」连得上`)
    else ctx.toast.error(result.detail ?? `无法连接数据源「${source.name}」`)
  } catch (caught) {
    ctx.toast.error(describeError(caught))
  } finally {
    if (ctx.busyId.value === source.id) {
      ctx.busyId.value = null
      ctx.busyAction.value = null
    }
  }
}

/**
 * 创建新的数据源。
 * @param ctx 写操作上下文
 * @param input 新建数据源参数
 */
async function create(
  ctx: Ctx,
  input: CollectSourceCreateInput,
): Promise<string | null> {
  if (ctx.formSaving.value) return null
  ctx.formSaving.value = true
  try {
    const created = await collect.createSource(input)
    ctx.formOpen.value = false
    ctx.toast.success('数据源已创建')
    await ctx.reload()
    return created.id
  } catch (caught) {
    ctx.toast.error(describeError(caught))
    return null
  } finally {
    ctx.formSaving.value = false
  }
}

/**
 * 更新当前编辑的数据源配置。
 * @param ctx 写操作上下文
 * @param input 更新数据源参数
 */
async function update(
  ctx: Ctx,
  input: CollectSourceUpdateInput,
): Promise<void> {
  const target = ctx.formSource.value
  if (target === null || ctx.formSaving.value) return
  ctx.formSaving.value = true
  try {
    await collect.updateSource(target.id, input)
    ctx.formOpen.value = false
    ctx.toast.success('数据源已保存')
    await ctx.reload()
  } catch (caught) {
    ctx.toast.error(describeError(caught))
  } finally {
    ctx.formSaving.value = false
  }
}

/**
 * 创建数据源写操作集合。
 * @param reload 变更完成后的列表刷新回调
 * @param onCertificateRequired 缺少客户端证书时的引导回调
 */
export function useSourceOps(
  reload: () => Promise<void>,
  onCertificateRequired?: () => void,
): SourceOps {
  const ctx: Ctx = {
    onCertificateRequired,
    confirm: useConfirm(),
    toast: useToast(),
    reload,
    busyId: ref<string | null>(null),
    busyAction: ref<SourceBusyAction | null>(null),
    formOpen: ref(false),
    formSaving: ref(false),
    formSource: ref<CollectSource | null>(null),
  }
  return {
    busyId: ctx.busyId,
    busyAction: ctx.busyAction,
    formOpen: ctx.formOpen,
    formSaving: ctx.formSaving,
    formSource: ctx.formSource,
    openCreate: () => {
      if (ctx.formSaving.value) return
      ctx.formSource.value = null
      ctx.formOpen.value = true
    },
    openEdit: (source) => {
      if (ctx.formSaving.value) return
      ctx.formSource.value = source
      ctx.formOpen.value = true
    },
    setEnabled: (source, next) => setEnabled(ctx, source, next),
    test: (source) => test(ctx, source),
    create: (input) => create(ctx, input),
    update: (input) => update(ctx, input),
  }
}
