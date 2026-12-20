/**
 * @fileoverview 点位写动作契约：未核验寻址串告警、删除二次确认、写值不重试与导出。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { CollectPoint, CollectPointItemInput } from '@dt/contracts'

const toast = {
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}
const confirm = {
  ask: vi.fn(),
}

vi.mock('@dt/ui', () => ({
  useToast: () => toast,
  useConfirm: () => confirm,
}))

import { TransportError } from '@/api/client'
import * as collect from '@/api/collect'
import * as downloadMod from '@/utils/downloadJson'
import { usePointOps } from '@/pages/Collect/scripts/usePointOps'

// 测试用采集点位数据
const POINT: CollectPoint = {
  id: 'pt-1',
  source_id: 'src-1',
  node_key: 'opcua:src-1:T01',
  code: 'T01',
  name: '供水温度',
  description: '',
  address: 'ns=2;s=T01',
  data_type: 'float',
  unit: '℃',
  sampling_interval_ms: 1000,
  deadband: 0.1,
  archive_enabled: true,
  archive_max_interval_ms: 60000,
  archive_retention_days: 90,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
}

// 测试用点位创建输入
const ITEM_INPUT: CollectPointItemInput = {
  code: 'T01',
  name: '供水温度',
  address: 'ns=2;s=T01',
  data_type: 'float',
}

afterEach(() => {
  toast.success.mockReset()
  toast.warning.mockReset()
  toast.error.mockReset()
  confirm.ask.mockReset()
  vi.restoreAllMocks()
})

/** 验证点位操作组合式函数的告警、确认、写值与导出行为。 */
describe('usePointOps', () => {
  /** 验证创建与更新遇到未校验寻址串时发出告警，失败时提示错误。 */
  it('创建与更新遇到 unverified 寻址串发出告警，失败时报错误提示', async () => {
    const ops = usePointOps(() => 'src-1')

    vi.spyOn(collect, 'createPoints').mockResolvedValueOnce({
      items: [POINT],
      address_checks: [
        { address: 'ns=2;s=T01', status: 'unverified', detail: '采集器离线' },
      ],
    })
    expect(await ops.create(ITEM_INPUT)).toBe(true)
    expect(toast.warning).toHaveBeenCalledWith('采集器离线')
    expect(toast.success).toHaveBeenCalledWith('点位已创建')

    vi.spyOn(collect, 'createPoints').mockRejectedValueOnce(
      new TransportError(409, '冲突'),
    )
    expect(await ops.create(ITEM_INPUT)).toBe(false)
    expect(toast.error).toHaveBeenCalledWith('冲突')

    vi.spyOn(collect, 'updatePoint').mockResolvedValueOnce({
      point: POINT,
      address_check: {
        address: 'ns=2;s=T01',
        status: 'unverified',
        detail: '   ',
      },
    })
    expect(await ops.update('pt-1', { name: '新名' })).toBe(true)
    expect(toast.warning).toHaveBeenCalledWith(
      '寻址串尚未经现场验证，请在采集启动后核对点位读数。',
    )

    vi.spyOn(collect, 'updatePoint').mockRejectedValueOnce(
      new TransportError(500, '保存失败'),
    )
    expect(await ops.update('pt-1', { name: '新名' })).toBe(false)
    expect(toast.error).toHaveBeenCalledWith('保存失败')
  })

  /** 验证删除操作遵循二次确认，写值操作区分确认与未确认且不自动重试。 */
  it('删除先确认、取消不发请求，下发写值区分确认与未确认且不重试', async () => {
    const ops = usePointOps(() => 'src-1')
    const deleteSpy = vi.spyOn(collect, 'deletePoint').mockResolvedValue()

    confirm.ask.mockResolvedValueOnce(false)
    expect(await ops.remove(POINT)).toBe(false)
    expect(deleteSpy).not.toHaveBeenCalled()

    confirm.ask.mockResolvedValueOnce(true)
    expect(await ops.remove(POINT)).toBe(true)
    expect(toast.success).toHaveBeenCalledWith('点位已删除')

    confirm.ask.mockResolvedValueOnce(true)
    deleteSpy.mockRejectedValueOnce(new TransportError(409, '被大屏引用'))
    expect(await ops.remove(POINT)).toBe(false)
    expect(toast.error).toHaveBeenCalledWith('被大屏引用')

    const writeSpy = vi
      .spyOn(collect, 'writePoint')
      .mockResolvedValueOnce({
        point_id: 'pt-1',
        node_key: POINT.node_key,
        is_written: true,
      })
      .mockResolvedValueOnce({
        point_id: 'pt-1',
        node_key: POINT.node_key,
        is_written: false,
      })
      .mockRejectedValueOnce(new Error('超时'))

    expect(await ops.write(POINT, { value: 25, key: 'k-1' })).toBe(true)
    expect(toast.success).toHaveBeenCalledWith('已向「供水温度」下发')

    expect(await ops.write(POINT, { value: 26, key: 'k-2' })).toBe(false)
    expect(toast.error).toHaveBeenCalledWith(
      '采集端未确认写入结果。请先核对设备实际状态，避免重复写入。',
    )

    expect(await ops.write(POINT, { value: 27, key: 'k-3' })).toBe(false)
    expect(writeSpy).toHaveBeenCalledTimes(3)
  })

  /** 验证导出与全量拉取可获取点位并在请求失败时提示错误。 */
  it('exportCsv 和 fetchAll 拉取全部点位并在异常时给出提示', async () => {
    const ops = usePointOps(() => 'src-1')
    const listSpy = vi.spyOn(collect, 'listPoints').mockResolvedValueOnce({
      items: [POINT],
      page: 1,
      size: 200,
      total: 1,
    })
    const downloadSpy = vi
      .spyOn(downloadMod, 'downloadCsv')
      .mockImplementation(() => undefined)

    await ops.exportCsv('PLC01')
    expect(downloadSpy).toHaveBeenCalledTimes(1)
    expect(toast.success).toHaveBeenCalledWith('已导出 1 个点位')

    listSpy.mockResolvedValueOnce({
      items: [POINT],
      page: 1,
      size: 200,
      total: 1,
    })
    expect(await ops.fetchAll()).toEqual([POINT])

    listSpy.mockRejectedValueOnce(new TransportError(500, '拉取失败'))
    await ops.exportCsv('PLC01')
    expect(toast.error).toHaveBeenCalledWith('拉取失败')
  })
})
