/** @fileoverview 西门子 S7 寻址、参数校验、DB 源码解析与 CSV 预检单测。 */
import { describe, expect, it } from 'vitest'
import { parsePointCsv, templateCsv } from '@/pages/Collect/scripts/pointCsv'
import { checkCsvRow } from '@/pages/Collect/scripts/pointCsvRow'
import { validateSourceForm } from '@/pages/Collect/scripts/sourceFormPayload'
import {
  checkS7Address,
  classicS7Label,
  formatS7Address,
  parseClassicS7Notation,
} from '@/pages/Collect/scripts/s7Address'
import {
  generateS7BatchDrafts,
  parseS7DbSource,
} from '@/pages/Collect/scripts/s7DbParser'
import {
  defaultS7Options,
  formatS7Summary,
  s7ModelPreset,
  validateS7Endpoint,
  validateS7Options,
} from '@/pages/Collect/scripts/s7Options'

/** S7 规范寻址校验与西门子经典记法解析契约。 */
describe('checkS7Address 与经典记法解析', () => {
  /** 验证全部存储区与数据类型校验结果及经典对照记法。 */
  it('校验 DB/I/Q/M/V 与全部支持的数据类型并给出对照记法', () => {
    const f = checkS7Address('DB10:8:float32')
    expect(f.error).toBeNull()
    expect(f.dataType).toBe('float')
    expect(f.parsed && classicS7Label(f.parsed)).toBe('DB10.DBD8')

    const bit = checkS7Address('DB10:0.3:bool')
    expect(bit.error).toBeNull()
    expect(bit.dataType).toBe('bool')
    expect(bit.parsed && classicS7Label(bit.parsed)).toBe('DB10.DBX0.3')

    const v = checkS7Address('V:100:uint16')
    expect(v.error).toBeNull()
    expect(v.dataType).toBe('int')
    expect(v.parsed && classicS7Label(v.parsed)).toBe('VW100')

    const s = checkS7Address('DB20:14:string[20]')
    expect(s.error).toBeNull()
    expect(s.dataType).toBe('string')
    expect(s.parsed?.byteSize).toBe(22)

    const c = checkS7Address('DB20:40:char[16]')
    expect(c.error).toBeNull()
    expect(c.parsed?.byteSize).toBe(16)
  })

  /** 验证非法寻址串均被拦截并返回错误说明。 */
  it.each([
    'DB10:0',
    'DB0:0:int16',
    'X:0:int16',
    'DB10:0:bool',
    'DB10:0.8:bool',
    'DB10:0.1:int16',
    'DB10:0:unknown',
    'DB10:0:string[201]',
    'DB10:65534:float32',
  ])('拒绝不合法寻址串 %s', (bad) => {
    expect(checkS7Address(bad).error).not.toBeNull()
  })

  /** 验证西门子经典记法可解析为结构化地址并支持格式化输出。 */
  it('将西门子经典记法解析回结构化字段', () => {
    const bit = parseClassicS7Notation('DB10.DBX0.3')
    expect(bit).toMatchObject({
      area: 'db',
      dbNumber: 10,
      byteOffset: 0,
      bitOffset: 3,
      kind: 'bool',
      ambiguousNote: null,
    })
    const real = parseClassicS7Notation('%DB10.DBD8')
    expect(real).toMatchObject({
      area: 'db',
      dbNumber: 10,
      byteOffset: 8,
      kind: 'float32',
    })
    expect(real?.ambiguousNote).toContain('float32')
    expect(parseClassicS7Notation('VW100')).toMatchObject({
      area: 'v',
      byteOffset: 100,
      kind: 'int16',
    })
    expect(parseClassicS7Notation('M0.5')).toMatchObject({
      area: 'm',
      byteOffset: 0,
      bitOffset: 5,
      kind: 'bool',
    })
    expect(parseClassicS7Notation('not-s7')).toBeNull()
    expect(
      formatS7Address({
        area: 'db',
        dbNumber: 10,
        byteOffset: 14,
        bitOffset: null,
        kind: 'string',
        strLength: 20,
      }),
    ).toBe('DB10:14:string[20]')
  })
})

/** S7 机型预设参数、连接摘要与端点校验契约。 */
describe('S7 连接参数与端点校验', () => {
  /** 验证常用机型默认连接预设与参数摘要格式。 */
  it('为常用西门子机型提供正确默认预设并生成摘要', () => {
    const smart = defaultS7Options('s7_200_smart')
    expect(smart.connection_mode).toBe('tsap')
    expect(formatS7Summary(smart)).toBe('S7-200-SMART · TSAP 0100/0200')
    expect(s7ModelPreset('s7_300').slot).toBe('2')
    expect(formatS7Summary(defaultS7Options('s7_1500'))).toBe(
      'S7-1500 · Rack 0 / Slot 1',
    )
    expect(validateS7Options(smart)).toBeNull()
  })

  /** 验证端点格式约束及非法连接参数拦截规则。 */
  it('校验 Endpoint 必须为 s7://IP:端口 且拦截非法参数', () => {
    expect(validateS7Endpoint('s7://192.168.10.20:102')).toBeNull()
    expect(validateS7Endpoint('s7://[::1]:1102')).toBeNull()
    expect(validateS7Endpoint('s7://plc.local:102')).toContain('IP')
    expect(validateS7Endpoint('s7://192.168.10.20')).toContain('端口')
    expect(validateS7Endpoint('modbus.tcp://192.168.10.20:102')).not.toBeNull()
    expect(validateS7Options({ unknown_key: '1' })).toContain('不支持')
    expect(validateS7Options({ rack: '9' })).toContain('0–7')
    expect(validateS7Options({ local_tsap: 'ZZ' })).toContain('十六进制')
  })
})

/** DB 源码解析、连续阵列生成、CSV 预检与轮询周期校验契约。 */
describe('DB 块源码解析、批量阵列生成与 CSV 预检', () => {
  /** 验证按非优化 DB 对齐规则解析 SCL 源码变量定义。 */
  it('按非优化 DB 对齐规则解析 TIA Portal SCL 源码', () => {
    const scl = `DATA_BLOCK "DB10"
STRUCT
  OvenTemp : Real; // 炉膛温度
  MotorRun : Bool; // 电机运行
  HasAlarm : Bool; // 告警
  MotorRpm : Int; // 转速
  BatchNo : String[20]; // 批次号
END_STRUCT;`
    const parsed = parseS7DbSource(10, scl)
    expect(parsed.error).toBeNull()
    expect(parsed.rows.map((row) => row.address)).toEqual([
      'DB10:0:float32',
      'DB10:4.0:bool',
      'DB10:4.1:bool',
      'DB10:6:int16',
      'DB10:8:string[20]',
    ])
    expect(parsed.rows[0]?.name).toBe('炉膛温度')
    expect(parsed.rows[0]?.classic).toBe('DB10.DBD0')
    expect(parsed.rows[4]?.classic).toBe('DB10.DBB8 (22B)')
  })

  /** 验证制表符变量表解析与连续偏移阵列点位生成。 */
  it('支持带显式偏移列的 Excel 制表符变量表与连续阵列生成', () => {
    const tsv = 'Temp\tReal\t12\t出口温度\nFlag\tBool\t16.3\t运行位'
    const parsed = parseS7DbSource(5, tsv)
    expect(parsed.rows.map((row) => row.address)).toEqual([
      'DB5:12:float32',
      'DB5:16.3:bool',
    ])

    const series = generateS7BatchDrafts({
      area: 'db',
      dbNumber: 10,
      startByte: 0,
      stepBytes: 4,
      count: 3,
      kind: 'float32',
      codePrefix: 'zone',
      namePrefix: '温区',
    })
    expect(series.error).toBeNull()
    expect(series.rows.map((row) => row.address)).toEqual([
      'DB10:0:float32',
      'DB10:4:float32',
      'DB10:8:float32',
    ])
    expect(series.rows.map((row) => row.classic)).toEqual([
      'DB10.DBD0',
      'DB10.DBD4',
      'DB10.DBD8',
    ])
  })

  /** 验证 S7 CSV 模板通过预检且拦截类型或地址错误。 */
  it('S7 CSV 导入模板可被预检通过且拦截类型不匹配', () => {
    const { rows } = parsePointCsv(templateCsv('s7'))
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(checkCsvRow(row, undefined, 's7').error).toBeNull()
    }
    const bad = checkCsvRow(
      {
        line: 1,
        item: {
          code: 't1',
          name: '温度',
          address: 'DB10:0:float32',
          data_type: 'bool',
        },
        error: null,
      },
      undefined,
      's7',
    )
    expect(bad.error).toContain('float')
    expect(templateCsv('modbus_tcp')).toContain('holding:0:float32')
    expect(templateCsv('opcua')).toContain('ns=2;s=')
    expect(
      checkCsvRow(
        {
          line: 2,
          item: {
            code: 'bad_addr',
            name: '错地址',
            address: 'DB70000:0:int16',
          },
          error: null,
        },
        undefined,
        's7',
      ).error,
    ).toContain('DB 块编号')
  })

  /** 验证轮询协议周期低于下限时被表单校验拦截。 */
  it.each([
    ['s7', 's7://192.168.10.20:102', '西门子 S7'],
    ['modbus_tcp', 'modbus.tcp://192.168.10.20:502', 'Modbus TCP'],
    ['http', 'https://api.example.com/metrics', 'HTTP'],
  ] as const)(
    '%s 轮询周期低于 1000ms 时被 sourceFormPayload 拦截',
    (protocol, endpoint, label) => {
      const error = validateSourceForm(
        {
          name: 'PLC',
          code: 'plc_1',
          description: '',
          protocol,
          endpoint,
          username: '',
          credential: '',
          isCredentialCleared: false,
          readMode: 'poll',
          pollIntervalMs: 500,
          isEnabled: false,
          securityMode: 'None',
          securityPolicy: 'None',
          serverCertificateSha256: '',
          certificateDer: '',
          extraOptions: protocol === 's7' ? defaultS7Options('s7_1200') : {},
        },
        false,
      )
      expect(error).toContain(`${label} 的轮询周期不能小于 1000 毫秒`)
    },
  )
})
