/**
 * @fileoverview 校验采集协议清单一致性及协议显示标签的翻译与回退契约。
 */
import { describe, expect, it } from 'vitest'

import { COLLECT_PROTOCOLS, COLLECT_READABLE_PROTOCOLS } from '@dt/contracts'
import { protocolLabel } from '@/features/collect/protocols'

/** 测试采集协议清单与显示标签转换规则。 */
describe('协议标签', () => {
  /** 验证可读协议清单与创建协议清单保持一致且包含 http。 */
  it('完整版本保留 reader 清单，创建协议已接受同一 HTTP 集合', () => {
    expect(COLLECT_READABLE_PROTOCOLS).toEqual(COLLECT_PROTOCOLS)
    expect(COLLECT_PROTOCOLS).toContain('http')
  })
  /** 验证已支持的每种协议均有对应的中文或标准显示标签。 */
  it('已实现的每一种协议都有一句人话，且不是原样回', () => {
    for (const protocol of COLLECT_PROTOCOLS) {
      expect(protocolLabel(protocol)).not.toBe(protocol)
    }
    expect(protocolLabel('opcua')).toBe('OPC UA')
    expect(protocolLabel('http')).toBe('HTTP / HTTPS')
  })

  /** 验证未识别的协议名称原样返回而不置空。 */
  it('认不出的协议原样回，不吞成空白', () => {
    expect(protocolLabel('modbus')).toBe('modbus')
    expect(protocolLabel('')).toBe('')
  })
})
