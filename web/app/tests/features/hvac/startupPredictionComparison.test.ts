/**
 * @fileoverview 历史/线上开机预测对比纯函数测试：格式化、0 分钟保留、来源标签、
 * 补全任务进度、明细映射与双图坐标计算。
 */
import { describe, expect, it } from 'vitest'
import type {
  PredictionVersionRef,
  ShutdownEpisode,
  ShutdownPredictionPoint,
  StartupEpisode,
  StartupPredictionBackfill,
  StartupPredictionPoint,
} from '@dt/contracts'

import {
  backfillProgress,
  buildErrorTrendGeometry,
  buildScatterGeometry,
  formatMinutesValue,
  formatSignedMinutes,
  formatVersionLabel,
  isBackfillActive,
  predictionSourceLabel,
  runningSetFilterOptions,
  toComparisonRows,
  versionFilterOptions,
} from '@/features/hvac/startupPredictionComparison'

const STAMP = '2026-08-12T02:00:00.000Z'

function makeBackfill(
  over: Partial<StartupPredictionBackfill> = {},
): StartupPredictionBackfill {
  return {
    id: 'job-1',
    room_id: 'room-1',
    batch_id: 'batch-1',
    status: 'running',
    should_recompute_backfilled: false,
    total_count: 40,
    processed_count: 10,
    predicted_count: 8,
    unavailable_count: 2,
    skipped_count: 5,
    error: null,
    requested_by: 'alice',
    completed_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

describe('startupPredictionComparison', () => {
  it('formats zero and positive durations consistently while keeping null as dash', () => {
    expect(formatMinutesValue(0)).toBe('0.0 分钟')
    expect(formatMinutesValue(12.34)).toBe('12.3 分钟')
    expect(formatMinutesValue(null)).toBe('—')
    expect(formatMinutesValue(undefined)).toBe('—')

    expect(formatSignedMinutes(0)).toBe('0.0 分钟')
    expect(formatSignedMinutes(2.5)).toBe('+2.5 分钟')
    expect(formatSignedMinutes(-1.75)).toBe('-1.8 分钟')
    expect(formatSignedMinutes(null)).toBe('—')
  })

  it('labels prediction sources and versions cleanly', () => {
    expect(predictionSourceLabel('recorded')).toBe('真实记录')
    expect(predictionSourceLabel('backfilled')).toBe('历史补全')
    expect(predictionSourceLabel(null)).toBe('')

    const named: PredictionVersionRef = {
      model_version_id: '12345678-aaaa-bbbb-cccc-000000000001',
      model_id: 'm1',
      name: '开机流程',
      version: 3,
      count: 12,
      recorded_count: 8,
      backfilled_count: 4,
    }
    expect(formatVersionLabel(named)).toBe('开机流程 v3')
    expect(formatVersionLabel({ ...named, name: null, version: null })).toBe(
      '版本 12345678',
    )
    expect(versionFilterOptions([named])).toEqual([
      { value: '', label: '全部模型版本' },
      { value: named.model_version_id, label: '开机流程 v3（12）' },
    ])
  })

  it('computes backfill active state and progress safely', () => {
    expect(isBackfillActive(null)).toBe(false)
    expect(isBackfillActive(makeBackfill({ status: 'queued' }))).toBe(true)
    expect(isBackfillActive(makeBackfill({ status: 'running' }))).toBe(true)
    expect(isBackfillActive(makeBackfill({ status: 'succeeded' }))).toBe(false)
    expect(isBackfillActive(makeBackfill({ status: 'failed' }))).toBe(false)

    expect(backfillProgress(makeBackfill())).toBe(25)
    expect(backfillProgress(makeBackfill({ total_count: 0 }))).toBe(0)
  })

  it('deduplicates running sets and maps episode comparison rows', () => {
    expect(
      runningSetFilterOptions([['K02', 'K01'], ['K01', 'K02'], ['K01']]),
    ).toEqual([
      { value: '', label: '全部组合' },
      { value: 'K01', label: 'K01' },
      { value: 'K01,K02', label: 'K01、K02' },
    ])

    const versionRef: PredictionVersionRef = {
      model_version_id: 'ver-1',
      model_id: 'm1',
      name: '开机模型',
      version: 2,
      count: 1,
      recorded_count: 1,
      backfilled_count: 0,
    }
    const episode: StartupEpisode = {
      started_at: STAMP,
      running_set: ['K01'],
      complied_at: STAMP,
      duration_minutes: 0,
      outcome: 'usable',
      readings: {},
      idle_minutes: 60,
      is_excluded: false,
      exclusion_reason: null,
      predicted_duration_minutes: 1.5,
      predicted_model_id: 'm1',
      predicted_model_version_id: 'ver-1',
      prediction_source: 'recorded',
    }
    const [row] = toComparisonRows([episode], [versionRef])
    expect(row?.actual).toBe('0 分钟')
    expect(row?.predicted).toBe('1.5 分钟')
    expect(row?.error).toBe('+1.5 分钟')
    expect(row?.sourceLabel).toBe('真实记录')
    expect(row?.versionLabel).toBe('开机模型 v2')
  })

  it('builds scatter and error trend geometry for recorded and backfilled points', () => {
    const points: StartupPredictionPoint[] = [
      {
        started_at: STAMP,
        running_set: ['K01'],
        actual_minutes: 0,
        predicted_duration_minutes: 2.0,
        prediction_source: 'recorded',
        predicted_model_version_id: 'v1',
      },
      {
        started_at: '2026-08-13T02:00:00.000Z',
        running_set: ['K01', 'K02'],
        actual_minutes: 18,
        predicted_duration_minutes: 15.0,
        prediction_source: 'backfilled',
        predicted_model_version_id: 'v2',
      },
    ]
    const scatter = buildScatterGeometry(points)
    expect(scatter.limit).toBe(20)
    expect(scatter.ticks.map((tick) => tick.value)).toEqual([0, 5, 10, 15, 20])
    expect(scatter.dots).toHaveLength(2)
    expect(scatter.dots[0]?.isRecorded).toBe(true)
    expect(scatter.dots[1]?.isRecorded).toBe(false)

    const trend = buildErrorTrendGeometry(points)
    expect(trend.dots).toHaveLength(2)
    expect(trend.minError).toBe(-4)
    expect(trend.maxError).toBe(4)
    expect(trend.ticks.map((tick) => tick.value)).toEqual([-4, -2, 0, 2, 4])
    expect(trend.polyline).toContain(' ')

    const largerPoints: StartupPredictionPoint[] = [
      {
        started_at: STAMP,
        running_set: ['K01'],
        actual_minutes: 44,
        predicted_duration_minutes: 39.0,
        prediction_source: 'backfilled',
        predicted_model_version_id: 'v1',
      },
    ]
    expect(
      buildScatterGeometry(largerPoints).ticks.map((tick) => tick.value),
    ).toEqual([0, 15, 30, 45, 60])
    expect(
      buildErrorTrendGeometry(largerPoints).ticks.map((tick) => tick.value),
    ).toEqual([-6, -3, 0, 3, 6])
  })

  it('maps shutdown episodes and shutdown prediction points identically', () => {
    const shutdownEpisode: ShutdownEpisode = {
      started_at: STAMP,
      running_set: ['K01', 'K02'],
      lost_at: '2026-08-12T02:18:00.000Z',
      loss_minutes: 18,
      hold_minutes: 18,
      outcome: 'usable',
      readings: {},
      is_excluded: false,
      exclusion_reason: null,
      predicted_loss_minutes: 21.5,
      predicted_model_id: 'm2',
      predicted_model_version_id: 'ver-sd',
      prediction_source: 'recorded',
    }
    const [row] = toComparisonRows(
      [shutdownEpisode],
      [
        {
          model_version_id: 'ver-sd',
          model_id: 'm2',
          name: '关机流程',
          version: 4,
          count: 1,
          recorded_count: 1,
          backfilled_count: 0,
        },
      ],
    )
    expect(row?.actual).toBe('18 分钟')
    expect(row?.predicted).toBe('21.5 分钟')
    expect(row?.error).toBe('+3.5 分钟')
    expect(row?.versionLabel).toBe('关机流程 v4')

    const points: ShutdownPredictionPoint[] = [
      {
        started_at: STAMP,
        running_set: ['K01', 'K02'],
        actual_minutes: 18,
        predicted_loss_minutes: 21.5,
        prediction_source: 'recorded',
        predicted_model_version_id: 'ver-sd',
      },
    ]
    expect(buildScatterGeometry(points).dots[0]?.title).toContain('21.5 分钟')
    expect(buildErrorTrendGeometry(points).dots[0]?.title).toContain(
      '+3.5 分钟',
    )
  })
})
