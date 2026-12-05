/** @fileoverview 根据房间台账建立空白的人工试算输入。 */
import type { AcUnitLiveReading } from '@dt/contracts'
import { listRoomUnits } from '@/features/hvac/locationCatalog'

import { describeError } from '@/composables/useAsyncList'
import type { RacedFetch } from '@/composables/useRacedFetch'
import { draftFromUnits } from '@/features/hvac/liveTest'
import type { LiveState } from './liveTestState'

export async function blankRoomReadings(
  room: string,
  signal: AbortSignal,
): Promise<AcUnitLiveReading[]> {
  const units = await listRoomUnits(room, signal)
  return units.map(({ serial }) => ({
    serial,
    sampled_at: null,
    is_running: null,
    readings: {
      workshop_temp_avg: null,
      workshop_humidity_avg: null,
      fresh_air_temp: null,
      fresh_air_humidity: null,
      chilled_water_supply_temp: null,
    },
  }))
}

export function loadManualReadings(
  room: string | undefined,
  state: LiveState,
  readingsFetch: RacedFetch,
): void {
  if (!room) return
  state.loadingReadings.value = true
  state.manualError.value = ''
  state.result.value = null
  state.recommendProblem.value = null
  void readingsFetch.run((signal) => blankRoomReadings(room, signal), {
    ok: (units) => {
      if (!units.length) {
        state.manualError.value = '该房间尚未配置机组。'
        return
      }
      state.manualUnits.value = units
      state.manualAt.value = new Date().toISOString()
      state.draft.value = draftFromUnits(units)
      state.isTuning.value = true
    },
    fail: (caught) => {
      state.manualError.value = describeError(caught)
    },
    settled: () => {
      state.loadingReadings.value = false
    },
  })
}
