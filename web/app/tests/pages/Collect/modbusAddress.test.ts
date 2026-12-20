/** @fileoverview Modbus 编辑和导入使用与服务端一致的地址示例。 */
import { expect, it } from 'vitest'
import cases from '../../../../../server/domain/collectwire/tests/fixtures/modbus_addresses.json'
import { checkModbusAddress } from '@/pages/Collect/scripts/modbusAddress'
import { parsePointCsv, templateCsv } from '@/pages/Collect/scripts/pointCsv'

/** 验证地址夹具的解码数据类型及合法性判断。 */
it.each(Object.entries(cases))('%s 的解码类型为 %s', (address, expected) => {
  const result = checkModbusAddress(address)
  expect(result.dataType).toBe(expected)
  expect(result.error === null).toBe(expected !== null)
})

/** 验证 Modbus CSV 模板示例的地址与数据类型一致。 */
it('Modbus CSV 模板的示例可通过地址与数据类型核对', () => {
  const { rows } = parsePointCsv(templateCsv('modbus_tcp'))
  expect(rows).toHaveLength(2)
  for (const row of rows) {
    expect(row.item?.data_type).toBe(
      checkModbusAddress(row.item?.address ?? '').dataType,
    )
  }
})
