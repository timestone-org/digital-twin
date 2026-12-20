/** @fileoverview 建模错误文案格式化的契约验证，确保逐字段原因不重复拼接。 */
import { describe, expect, it } from 'vitest'

import { ERROR_CODES } from '@dt/contracts'

import { BizError } from '@/api/client'
import { describeModelingError } from '@/pages/Modeling/scripts/instancePresentation'

/** 验证建模错误文案拼接与回退行为。 */
describe('describeModelingError', () => {
  /** 验证参数校验失败时逐字段原因仅出现一次。 */
  it('参数校验失败时逐字段原因只出现一次', () => {
    const caught = new BizError(
      ERROR_CODES.validationFailed,
      '参数校验失败',
      422,
      't',
      [{ field: 'configuration.nodes.n1', code: 'x', message: '缺少输入' }],
    )
    expect(describeModelingError(caught)).toBe('参数校验失败：n1：缺少输入')
  })

  /** 验证建模专属错误码会附带逐节点原因说明。 */
  it('建模专属码照样带出逐节点原因', () => {
    const caught = new BizError(41403, '配置不合法', 422, 't', [
      { field: 'configuration.nodes.n2', code: 'x', message: '列不存在' },
    ])
    expect(describeModelingError(caught)).toBe('配置不合法：n2：列不存在')
  })

  /** 验证无明细信息时回退为通用请求失败文案。 */
  it('没有 details 时退回通用文案', () => {
    expect(describeModelingError(new Error('x'))).toBe('请求失败，请重试')
  })
})
