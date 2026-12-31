/**
 * @fileoverview 锁住关机事件页签的呈现规则：失标时长 0 显示成 0 分钟、
 * 6 种结局的中文映射与语义色、曲线窗口裁剪及预测悬停偏差。
 */
import { describe, expect, it } from 'vitest'
import type { ShutdownEpisode } from '@dt/contracts'

import {
  formatShutdownPredictionHint,
  shutdownCurveWindow,
  shutdownOutcomeIntent,
  shutdownOutcomeLabel,
  shutdownOutcomeOptions,
  toShutdownEpisodeRows,
} from '@/pages/Hvac/Startups/scripts/shutdownView'

const STAMP = '2026-08-12T02:00:00.000Z'

function makeEpisode(over: Partial<ShutdownEpisode> = {}): ShutdownEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01', 'K02'],
    lost_at: '2026-08-12T02:18:00.000Z',
    loss_minutes: 18,
    hold_minutes: 18,
    outcome: 'usable',
    readings: {},
    is_excluded: false,
    exclusion_reason: null,
    ...over,
  }
}

describe('shutdownView', () => {
  it('maps every shutdown outcome to Chinese label and intent and passes unknown through', () => {
    expect(shutdownOutcomeOptions().map((opt) => opt.value)).toEqual([
      '',
      'usable',
      'pre_noncompliant',
      'restarted',
      'timeout',
      'data_gap',
      'unassessed',
    ])
    expect(shutdownOutcomeLabel('usable')).toBe('可用（已失标）')
    expect(shutdownOutcomeLabel('pre_noncompliant')).toBe('停前未达标')
    expect(shutdownOutcomeLabel('restarted')).toBe('未失标即复开')
    expect(shutdownOutcomeLabel('timeout')).toBe('超时未失标')
    expect(shutdownOutcomeLabel('data_gap')).toBe('数据有缺口')
    expect(shutdownOutcomeLabel('unassessed')).toBe('未评估')
    expect(shutdownOutcomeLabel('custom_future')).toBe('custom_future')

    expect(shutdownOutcomeIntent('usable')).toBe('success')
    expect(shutdownOutcomeIntent('data_gap')).toBe('danger')
    expect(shutdownOutcomeIntent('custom_future')).toBe('neutral')
  })

  it('pads shutdown curve window and clamps very long episodes to 180 minutes', () => {
    const normal = shutdownCurveWindow(makeEpisode())
    expect(normal.from).toBe('2026-08-12T01:50:00.000Z')
    expect(normal.to).toBe('2026-08-12T02:28:00.000Z')

    const longEpisode = shutdownCurveWindow(
      makeEpisode({
        lost_at: '2026-08-12T09:00:00.000Z',
        loss_minutes: 420,
        hold_minutes: 420,
      }),
    )
    expect(longEpisode.from).toBe('2026-08-12T01:50:00.000Z')
    expect(longEpisode.to).toBe('2026-08-12T05:10:00.000Z')

    const restarted = shutdownCurveWindow(
      makeEpisode({
        lost_at: null,
        loss_minutes: null,
        hold_minutes: 10,
        outcome: 'restarted',
      }),
    )
    expect(restarted.to).toBe('2026-08-12T02:40:00.000Z')
  })

  it('keeps zero loss_minutes visible and builds signed prediction hints', () => {
    const [zeroRow, missingRow] = toShutdownEpisodeRows([
      makeEpisode({
        lost_at: STAMP,
        loss_minutes: 0,
        hold_minutes: 0,
        predicted_loss_minutes: 1.5,
        prediction_source: 'recorded',
      }),
      makeEpisode({
        lost_at: null,
        loss_minutes: null,
        hold_minutes: 45,
        outcome: 'restarted',
        predicted_loss_minutes: null,
        prediction_source: null,
      }),
    ])
    expect(zeroRow?.lossDuration).toBe('0 分钟')
    expect(zeroRow?.holdDuration).toBe('0 分钟')
    expect(zeroRow?.predicted).toBe('1.5 分钟')
    expect(zeroRow?.predictionHint).toBe('真实记录 · 偏差 +1.5 分钟')

    expect(missingRow?.lossDuration).toBe('—')
    expect(missingRow?.holdDuration).toBe('45 分钟')
    expect(missingRow?.predicted).toBe('—')
    expect(formatShutdownPredictionHint(makeEpisode())).toBe('暂无预测记录')
  })
})
