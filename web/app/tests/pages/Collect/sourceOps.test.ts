/** @fileoverview 数据源表单写请求单飞，失败后保留表单并允许显式重提。 */
import type {
  CollectConnectivity,
  CollectSource,
  CollectSourceCreateInput,
} from '@dt/contracts'
import { useConfirm } from '@dt/ui'
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as collectApi from '@/api/collect'
import { BizError } from '@/api/client'
import { useSourceOps } from '@/pages/Collect/scripts/useSourceOps'

// 测试用 HTTP 数据源创建输入
const INPUT: CollectSourceCreateInput = {
  name: 'HTTP 能源接口',
  code: 'energy_http',
  protocol: 'http',
  endpoint: 'https://api.example.com/metrics',
  read_mode: 'poll',
  poll_interval_ms: 1000,
  is_enabled: true,
}
/** 构造测试用 HTTP 数据源对象。 */
function source(): CollectSource {
  return {
    id: 's1',
    name: 'HTTP 能源接口',
    code: 'energy_http',
    description: null,
    protocol: 'http',
    endpoint: 'https://api.example.com/metrics',
    username: null,
    has_credential: false,
    options_json: {},
    read_mode: 'poll',
    poll_interval_ms: 1000,
    is_enabled: true,
    point_count: 0,
    live_point_limit: 1000,
    runtime: {
      state: 'unknown',
      point_count: 0,
      error_category: null,
      error_detail: null,
      leader_instance: null,
      updated_at: null,
    },
    created_at: '2026-10-07T00:00:00Z',
    updated_at: '2026-10-07T00:00:00Z',
  }
}
/** 创建可手动解决或拒绝的延迟 Promise 辅助对象。 */
function deferred<Value>() {
  /** 默认占位完成回调。 */
  let resolve: (value: Value) => void = () => undefined
  /** 默认占位失败回调。 */
  let reject: (error: Error) => void = () => undefined
  const promise = new Promise<Value>((done, fail) => {
    resolve = done
    reject = fail
  })
  return { promise, resolve, reject }
}
afterEach(() => {
  useConfirm().resolve(false)
  vi.restoreAllMocks()
})

/** 验证启用加密源缺少客户端证书时引导创建证书且不自动重试。 */
it('启用加密源缺少证书时打开客户端证书，不自动重试连接', async () => {
  const show = vi.fn()
  const update = vi
    .spyOn(collectApi, 'updateSource')
    .mockRejectedValue(new BizError(41118, '请创建客户端证书', 409, 'test'))
  const ops = useSourceOps(() => Promise.resolve(), show)
  const secure = {
    ...source(),
    protocol: 'opcua',
    is_enabled: false,
  } satisfies CollectSource
  await ops.setEnabled(secure, true)
  expect(show).toHaveBeenCalledTimes(1)
  expect(update).toHaveBeenCalledTimes(1)
  const disabling = ops.setEnabled(secure, false)
  useConfirm().resolve(true)
  await disabling
  expect(show).toHaveBeenCalledTimes(1)
})

/** 验证断开数据源危险确认与多数据源按源解锁及同源防重入行为。 */
describe('断开确认与按源忙碌解锁', () => {
  /** 验证断开数据源先触发危险二次确认，取消不写接口，确认后才停用。 */
  it('断开数据源前须经危险确认，取消不提交停用，确认后才更新状态', async () => {
    const update = vi
      .spyOn(collectApi, 'updateSource')
      .mockResolvedValue({ ...source(), is_enabled: false })
    const ops = useSourceOps(() => Promise.resolve())
    const target = source()
    const confirmApi = useConfirm()

    const cancelled = ops.setEnabled(target, false)
    expect(confirmApi.pending.value).toMatchObject({
      danger: true,
      title: '断开数据源',
      confirmText: '断开',
    })
    expect(confirmApi.pending.value?.message).toContain(target.name)
    expect(confirmApi.pending.value?.message).toContain(
      '停止该数据源下全部点位的实时采集与历史归档',
    )
    confirmApi.resolve(false)
    await cancelled
    expect(update).not.toHaveBeenCalled()

    const confirmed = ops.setEnabled(target, false)
    confirmApi.resolve(true)
    await confirmed
    expect(update).toHaveBeenCalledExactlyOnceWith(target.id, {
      is_enabled: false,
    })
  })

  /** 验证同源在途时阻止重入，多源交替完成时仅按源标识重置忙碌态。 */
  it('同源请求在途时拒绝重入，且旧源结束不会提前清空新源忙碌态', async () => {
    const first = deferred<CollectConnectivity>()
    const second = deferred<CollectConnectivity>()
    const testSpy = vi
      .spyOn(collectApi, 'testSource')
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
    const updateSpy = vi
      .spyOn(collectApi, 'updateSource')
      .mockResolvedValue(source())
    const ops = useSourceOps(() => Promise.resolve())
    const srcA = source()
    const srcB: CollectSource = { ...source(), id: 's2', name: '二号数据源' }

    const taskA = ops.test(srcA)
    expect(ops.busyId.value).toBe('s1')
    expect(ops.busyAction.value).toBe('test')

    await ops.test(srcA)
    await ops.setEnabled(srcA, true)
    expect(testSpy).toHaveBeenCalledTimes(1)
    expect(updateSpy).not.toHaveBeenCalled()

    const taskB = ops.test(srcB)
    expect(ops.busyId.value).toBe('s2')
    expect(ops.busyAction.value).toBe('test')

    first.resolve({
      source_id: 's1',
      is_reachable: true,
      detail: null,
    })
    await taskA
    expect(ops.busyId.value).toBe('s2')
    expect(ops.busyAction.value).toBe('test')

    second.resolve({
      source_id: 's2',
      is_reachable: true,
      detail: null,
    })
    await taskB
    expect(ops.busyId.value).toBeNull()
    expect(ops.busyAction.value).toBeNull()
  })
})

/** 验证数据源表单写请求在途期间的单飞互斥与失败恢复行为。 */
describe('表单写请求单飞', () => {
  /** 验证创建提交及后续刷新完成前拒绝并发写入与切换表单对象。 */
  it('提交到列表刷新结束前不能发起另一次写入或切换表单资源', async () => {
    const pending = deferred<CollectSource>()
    const refresh = deferred<void>()
    const create = vi
      .spyOn(collectApi, 'createSource')
      .mockReturnValue(pending.promise)
    const update = vi
      .spyOn(collectApi, 'updateSource')
      .mockResolvedValue(source())
    const ops = useSourceOps(() => refresh.promise)
    ops.openCreate()
    const first = ops.create(INPUT)
    expect(ops.formSaving.value).toBe(true)
    expect(await ops.create(INPUT)).toBeNull()
    ops.openEdit(source())
    expect(ops.formSource.value).toBeNull()
    await ops.update({ name: '第二个草稿' })
    expect(create).toHaveBeenCalledTimes(1)
    expect(update).not.toHaveBeenCalled()
    pending.resolve(source())
    await pending.promise
    expect(ops.formSaving.value).toBe(true)
    ops.openCreate()
    expect(ops.formOpen.value).toBe(false)
    refresh.resolve()
    expect(await first).toBe('s1')
    expect(ops.formSaving.value).toBe(false)
  })

  /** 验证编辑提交期间拒绝重复保存与打开新建，完成后恢复可用。 */
  it('编辑请求期间重复保存及新建入口被拒，完成后可开启新表单', async () => {
    const pending = deferred<CollectSource>()
    const update = vi
      .spyOn(collectApi, 'updateSource')
      .mockReturnValue(pending.promise)
    const ops = useSourceOps(() => Promise.resolve())
    ops.openEdit(source())
    const first = ops.update({ name: '新名称' })
    await ops.update({ name: '重复保存' })
    ops.openCreate()
    expect(ops.formSource.value?.id).toBe('s1')
    expect(update).toHaveBeenCalledExactlyOnceWith('s1', { name: '新名称' })
    pending.resolve(source())
    await first
    expect(ops.formSaving.value).toBe(false)
    expect(ops.formOpen.value).toBe(false)
    ops.openCreate()
    expect(ops.formSource.value).toBeNull()
    expect(ops.formOpen.value).toBe(true)
  })

  /** 验证创建失败后释放忙碌状态并保留表单以便再次提交。 */
  it('创建失败释放在途闸并保留表单，下一次显式提交可成功', async () => {
    const create = vi
      .spyOn(collectApi, 'createSource')
      .mockRejectedValueOnce(new Error('创建失败'))
      .mockResolvedValueOnce(source())
    const ops = useSourceOps(() => Promise.resolve())
    ops.openCreate()
    expect(await ops.create(INPUT)).toBeNull()
    expect(ops.formOpen.value).toBe(true)
    expect(ops.formSaving.value).toBe(false)
    expect(await ops.create(INPUT)).toBe('s1')
    expect(create).toHaveBeenCalledTimes(2)
  })

  /** 验证编辑失败后释放忙碌状态并保留原资源和表单。 */
  it('编辑失败释放在途闸并保留原资源和表单', async () => {
    vi.spyOn(collectApi, 'updateSource').mockRejectedValue(
      new Error('保存失败'),
    )
    const ops = useSourceOps(() => Promise.resolve())
    ops.openEdit(source())
    await ops.update({ name: '新名称' })
    expect(ops.formSaving.value).toBe(false)
    expect(ops.formOpen.value).toBe(true)
    expect(ops.formSource.value?.id).toBe('s1')
  })
})
