/**
 * @fileoverview StartupPredictionComparison 组件契约：三卡指标（含 0 分钟与等待）、
 * 来源/版本筛选、图表截断提示、权限控制与异步历史补全触发。
 */
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import type {
  CursorPage,
  ShutdownEpisode,
  ShutdownPredictionSummary,
  StartupEpisode,
  StartupPredictionBackfill,
  StartupPredictionSummary,
} from '@dt/contracts'
import { PERMISSION_CODES } from '@dt/contracts'
import { DtConfirmHost, DtToastHost, useConfirm, useToast } from '@dt/ui'

import * as hvac from '@/api/hvac'
import StartupPredictionComparison from '@/features/hvac/StartupPredictionComparison.vue'
import { useAuthStore } from '@/stores/auth'

const STAMP = '2026-08-12T02:00:00.000Z'

function signIn(codes: string[]): void {
  const auth = useAuthStore()
  auth.user = {
    id: 'u1',
    username: 'alice',
    email: 'alice@example.com',
    full_name: null,
    avatar_url: null,
    phone: null,
    is_active: true,
    last_login_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    role: { id: 'r1', name: 'admin', description: null, is_builtin: true },
    role_permissions: codes,
    direct_permissions: [],
    permissions: codes,
  }
  auth.accessToken = 'token'
}

function makeSummary(
  over: Partial<StartupPredictionSummary> = {},
): StartupPredictionSummary {
  return {
    total_episodes: 5,
    predicted_episodes: 4,
    missing_predictions: 1,
    overall: {
      sample_count: 4,
      mae: 2.5,
      rmse: 3.1,
      bias: 0.4,
      zero_count: 1,
      zero_mae: 1.0,
      waiting_count: 3,
      waiting_mae: 3.0,
    },
    recorded: {
      sample_count: 2,
      mae: 1.5,
      rmse: 2.0,
      bias: -0.5,
      zero_count: 1,
      zero_mae: 1.0,
      waiting_count: 1,
      waiting_mae: 2.0,
    },
    backfilled: {
      sample_count: 2,
      mae: 3.5,
      rmse: 4.0,
      bias: 1.3,
      zero_count: 0,
      zero_mae: null,
      waiting_count: 2,
      waiting_mae: 3.5,
    },
    versions: [
      {
        model_version_id: 'ver-1',
        model_id: 'model-1',
        name: '开机流程',
        version: 1,
        count: 4,
        recorded_count: 2,
        backfilled_count: 2,
      },
    ],
    points: [
      {
        started_at: STAMP,
        running_set: ['K01'],
        actual_minutes: 0,
        predicted_duration_minutes: 1.0,
        prediction_source: 'recorded',
        predicted_model_version_id: 'ver-1',
      },
      {
        started_at: '2026-08-13T02:00:00.000Z',
        running_set: ['K01'],
        actual_minutes: 15,
        predicted_duration_minutes: 18.0,
        prediction_source: 'backfilled',
        predicted_model_version_id: 'ver-1',
      },
    ],
    is_points_truncated: false,
    latest_backfill: null,
    ...over,
  }
}

function makeEpisode(over: Partial<StartupEpisode> = {}): StartupEpisode {
  return {
    started_at: STAMP,
    running_set: ['K01'],
    complied_at: STAMP,
    duration_minutes: 0,
    outcome: 'usable',
    readings: {},
    idle_minutes: 60,
    is_excluded: false,
    exclusion_reason: null,
    predicted_duration_minutes: 1.0,
    predicted_model_id: 'model-1',
    predicted_model_version_id: 'ver-1',
    prediction_source: 'recorded',
    ...over,
  }
}

function makeBackfillJob(
  over: Partial<StartupPredictionBackfill> = {},
): StartupPredictionBackfill {
  return {
    id: 'bf-1',
    room_id: 'room-1',
    batch_id: 'batch-1',
    status: 'running',
    should_recompute_backfilled: false,
    total_count: 10,
    processed_count: 4,
    predicted_count: 3,
    unavailable_count: 1,
    skipped_count: 2,
    error: null,
    requested_by: 'tester',
    completed_at: null,
    created_at: STAMP,
    updated_at: STAMP,
    ...over,
  }
}

function mountHost(
  roomId = 'room-1',
  kind: 'startup' | 'shutdown' = 'startup',
) {
  return mount(
    {
      components: { StartupPredictionComparison, DtConfirmHost, DtToastHost },
      template:
        '<div><StartupPredictionComparison :kind="kind" :room-id="roomId" /><DtConfirmHost /><DtToastHost /></div>',
      data: () => ({ roomId, kind }),
    },
    { attachTo: document.body },
  )
}

enableAutoUnmount(afterEach)

beforeEach(() => {
  setActivePinia(createPinia())
  useToast().clear()
  signIn([PERMISSION_CODES.acView, PERMISSION_CODES.acManage])
  vi.spyOn(hvac, 'getStartupPredictionSummary').mockResolvedValue(makeSummary())
  vi.spyOn(hvac, 'listStartupEpisodes').mockResolvedValue({
    items: [makeEpisode()],
    next: null,
    has_more: false,
  } satisfies CursorPage<StartupEpisode>)
  vi.spyOn(hvac, 'listStartupPredictionBackfills').mockResolvedValue([])
})

afterEach(() => {
  vi.restoreAllMocks()
  document.body.innerHTML = ''
})

describe('StartupPredictionComparison', () => {
  it('renders overall, recorded, and backfilled metrics including 0-min and waiting splits', async () => {
    const wrapper = mountHost()
    await flushPromises()

    const text = wrapper.text()
    expect(text).toContain('历史 / 线上预测对比')
    expect(text).toContain('未预测 1 条')
    expect(text).toContain('全部已预测')
    expect(text).toContain('真实记录')
    expect(text).toContain('历史补全')
    expect(text).toContain('0 分钟（1）：MAE 1.0 分钟')
    expect(text).toContain('等待事件（3）：MAE 3.0 分钟')
    expect(text).toContain('开机流程 v1')
    expect(hvac.listStartupEpisodes).toHaveBeenCalledWith(
      'room-1',
      expect.objectContaining({
        outcome: 'usable',
        include_excluded: false,
        has_prediction: true,
      }),
      expect.any(AbortSignal),
    )
  })

  it('hides backfill trigger for read-only accounts and triggers backfill when confirmed', async () => {
    signIn([PERMISSION_CODES.acView])
    const readonlyWrapper = mountHost()
    await flushPromises()
    expect(readonlyWrapper.text()).not.toContain('补全历史预测')
    readonlyWrapper.unmount()

    signIn([PERMISSION_CODES.acView, PERMISSION_CODES.acManage])
    const triggerSpy = vi
      .spyOn(hvac, 'backfillStartupPredictions')
      .mockResolvedValue(makeBackfillJob())
    const wrapper = mountHost()
    await flushPromises()

    const button = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === '补全历史预测',
    )
    expect(button).toBeDefined()
    button?.click()
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()

    expect(triggerSpy).toHaveBeenCalledWith('room-1', {
      should_recompute_backfilled: false,
    })
    expect(wrapper.text()).toContain('正在补全 4 / 10')
  })

  it('shows truncation notice when chart points exceed server cap', async () => {
    vi.mocked(hvac.getStartupPredictionSummary).mockResolvedValue(
      makeSummary({ is_points_truncated: true }),
    )
    const wrapper = mountHost()
    await flushPromises()
    expect(wrapper.text()).toContain('图表仅展示筛选范围内最近 2 次已预测开机')
  })

  it('supports shutdown prediction comparison and backfill when kind is shutdown', async () => {
    const shutdownSummary: ShutdownPredictionSummary = {
      ...makeSummary(),
      points: [
        {
          started_at: STAMP,
          running_set: ['K01'],
          actual_minutes: 12,
          predicted_loss_minutes: 14.5,
          prediction_source: 'recorded',
          predicted_model_version_id: 'ver-1',
        },
      ],
    }
    const shutdownEpisode: ShutdownEpisode = {
      started_at: STAMP,
      running_set: ['K01'],
      lost_at: '2026-08-12T02:12:00.000Z',
      loss_minutes: 12,
      hold_minutes: 12,
      outcome: 'usable',
      readings: {},
      is_excluded: false,
      exclusion_reason: null,
      predicted_loss_minutes: 14.5,
      predicted_model_id: 'model-1',
      predicted_model_version_id: 'ver-1',
      prediction_source: 'recorded',
    }
    vi.spyOn(hvac, 'getShutdownPredictionSummary').mockResolvedValue(
      shutdownSummary,
    )
    vi.spyOn(hvac, 'listShutdownEpisodes').mockResolvedValue({
      items: [shutdownEpisode],
      next: null,
      has_more: false,
    })
    vi.spyOn(hvac, 'listShutdownPredictionBackfills').mockResolvedValue([])
    const triggerSpy = vi
      .spyOn(hvac, 'backfillShutdownPredictions')
      .mockResolvedValue(makeBackfillJob())

    const wrapper = mountHost('room-1', 'shutdown')
    await flushPromises()

    expect(wrapper.text()).toContain('历史 / 线上关机预测对比')
    expect(wrapper.text()).toContain('延迟失标（3）：MAE 3.0 分钟')
    expect(wrapper.text()).toContain('14.5 分钟')
    expect(hvac.getShutdownPredictionSummary).toHaveBeenCalled()
    expect(hvac.listShutdownEpisodes).toHaveBeenCalled()

    const button = [...document.querySelectorAll('button')].find(
      (node) => node.textContent?.trim() === '补全历史预测',
    )
    button?.click()
    await flushPromises()
    useConfirm().resolve(true)
    await flushPromises()
    expect(triggerSpy).toHaveBeenCalledWith('room-1', {
      should_recompute_backfilled: false,
    })
  })
})
