/**
 * @fileoverview AI 助手启动装配开关与幂等行为测试。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { advanceTurn, probeCapability } from '@/api/assistant'
import { __resetAiBootstrap, installAiAssistant } from '@/bootstrap/ai'
import { __resetAiPorts, aiPorts, isAiInstalled } from '@/features/ai/ports'

beforeEach(() => {
  __resetAiBootstrap()
  __resetAiPorts()
})

afterEach(() => {
  __resetAiBootstrap()
  __resetAiPorts()
})

/** AI 助手装配开关测试。 */
describe('总开关', () => {
  /** 验证未装配时助手状态为未安装且端口为空。 */
  it('没装之前一个口子都没有', () => {
    expect(isAiInstalled()).toBe(false)
    expect(aiPorts()).toBeNull()
  })

  /** 验证装配后探测与推进端口均已注册。 */
  it('装上之后探测与推进两个口子都在', () => {
    installAiAssistant()
    expect(isAiInstalled()).toBe(true)
    expect(aiPorts()?.probe).toBe(probeCapability)
    expect(aiPorts()?.advance).toBe(advanceTurn)
  })

  /** 验证重复装配保持首次注册的端口实例。 */
  it('重复调只做第一次', () => {
    installAiAssistant()
    const first = aiPorts()
    installAiAssistant()
    expect(aiPorts()).toBe(first)
  })
})
