/** @fileoverview OPC UA 实例表单字段校验规则与默认命名空间生成测试。 */
import { expect, it } from 'vitest'
import {
  defaultNamespaceUri,
  instanceFieldErrors,
} from '@/pages/Tools/OpcuaServers/scripts/instanceFormRules'

// 合法实例表单基线数据
const VALID = {
  name: 'plant',
  endpointPath: '/digitaltwin',
  namespaceUri: 'urn:dt',
  policies: ['NoSecurity' as const],
}

/** 验证合规的表单取值不产生校验错误。 */
it('合规取值没有错误', () => {
  expect(instanceFieldErrors(VALID)).toEqual({})
})

/** 验证非法实例名称返回对应提示文案。 */
it.each([
  ['', '请填写名称'],
  ['1plant', '名称须以字母开头'],
  ['中文名', '名称须以字母开头'],
  ['a'.repeat(65), '64'],
])('名称 %s 不合规', (name, message) => {
  expect(instanceFieldErrors({ ...VALID, name }).name).toContain(message)
})

/** 验证端点路径、命名空间与安全策略必填规则。 */
it('端点路径须以 / 开头，命名空间与安全策略必填', () => {
  const errors = instanceFieldErrors({
    ...VALID,
    endpointPath: 'dt',
    namespaceUri: ' ',
    policies: [],
  })
  expect(errors.endpointPath).toContain('/')
  expect(errors.namespaceUri).toBe('请填写命名空间 URI')
  expect(errors.policies).toBe('至少勾选一种安全策略')
})

/** 验证根据实例名称生成默认命名空间 URI。 */
it('默认命名空间按名称生成，名称空着就留空', () => {
  expect(defaultNamespaceUri(' plant ')).toBe('urn:digitaltwin:plant')
  expect(defaultNamespaceUri('')).toBe('')
})
