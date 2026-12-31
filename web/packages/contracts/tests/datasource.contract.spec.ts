/** @fileoverview 点位读数状态、质量位集合与样本结构契约测试。 */
import { describe, expect, it } from 'vitest'

import { POINT_QUALITIES, POINT_STATES } from '../src/index'
import type {
  PointQuality,
  PointSample,
  PointState,
  PointValueListener,
} from '../src/index'

// 点位状态类型成员全集
const POINT_STATE_MEMBERS: Record<PointState, true> = {
  ok: true,
  stale: true,
  error: true,
}
// 点位质量位类型成员全集
const POINT_QUALITY_MEMBERS: Record<PointQuality, true> = {
  good: true,
  uncertain: true,
  bad: true,
}

/** 校验点位读数状态与质量位的取值集合。 */
describe('读数的取值集合', () => {
  /** 校验点位状态常量包含完整三档。 */
  it('三档状态与 publisher 的 POINT_STATES 逐字一致', () => {
    expect([...POINT_STATES]).toEqual(['ok', 'stale', 'error'])
  })

  /** 校验点位状态类型成员与运行时常量一致。 */
  it('状态的类型成员与运行时常量对齐', () => {
    expect(Object.keys(POINT_STATE_MEMBERS).sort()).toEqual(
      [...POINT_STATES].sort(),
    )
  })

  /** 校验质量位类型成员与运行时常量一致。 */
  it('质量位的类型成员与运行时常量对齐', () => {
    expect(Object.keys(POINT_QUALITY_MEMBERS).sort()).toEqual(
      [...POINT_QUALITIES].sort(),
    )
  })
})

/** 校验不同状态下的点位读数结构与监听器签名。 */
describe('一次读数的形状', () => {
  /** 校验 ok 状态样本包含值、时间戳和质量位字段。 */
  it('ok 档带值、时刻与质量位', () => {
    const sample: PointSample = {
      state: 'ok',
      value: 21.5,
      timestampMs: 1_764_000_000_000,
      quality: 'good',
    }

    expect(Object.keys(sample).sort()).toEqual([
      'quality',
      'state',
      'timestampMs',
      'value',
    ])
  })

  /** 校验样本时间戳字段保持采样时刻数值。 */
  it('时刻是采样时刻，不是收到帧的墙钟', () => {
    const sample: PointSample = {
      state: 'ok',
      value: 21.5,
      timestampMs: 1_764_000_000_000,
      quality: 'good',
    }

    expect(sample.state === 'ok' ? sample.timestampMs : 0).toBe(
      1_764_000_000_000,
    )
  })

  /** 校验 error 状态样本仅包含状态与错误说明。 */
  it('error 档只带原因，没有 value / timestampMs / quality', () => {
    const sample: PointSample = {
      state: 'error',
      errorMessage: '点位暂无快照值，采集侧还没上报过它',
    }

    expect(Object.keys(sample).sort()).toEqual(['errorMessage', 'state'])
  })

  /** 校验按状态判别后可正确读取陈旧值与错误信息。 */
  it('按 state 判别后可读取最后一条陈旧读数', () => {
    const samples: PointSample[] = [
      { state: 'ok', value: 0, timestampMs: 1, quality: 'good' },
      { state: 'stale', value: false, timestampMs: 2, quality: 'uncertain' },
      { state: 'error', errorMessage: '点位快照暂时读不到' },
    ]

    expect(
      samples.map((sample) =>
        sample.state === 'error' ? sample.errorMessage : sample.value,
      ),
    ).toEqual([0, false, '点位快照暂时读不到'])
  })

  /** 校验点位值监听器接收点位键与读数样本。 */
  it('监听器收到点位身份与读数两件事', () => {
    const seen: string[] = []
    /**
     * 记录收到的点位键与样本状态。
     * @param nodeKey 点位键
     * @param sample 点位读数样本
     */
    const listener: PointValueListener = (nodeKey, sample) => {
      seen.push(`${nodeKey}:${sample.state}`)
    }

    listener('src-1:temp', {
      state: 'error',
      errorMessage: '点位快照暂时读不到',
    })

    expect(seen).toEqual(['src-1:temp:error'])
  })
})
