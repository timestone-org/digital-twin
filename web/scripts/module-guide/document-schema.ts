/** @fileoverview 从编辑器实际使用的文档类型导出 MCP 嵌套字段、枚举及说明。 */
import { resolve } from 'node:path'
import ts from 'typescript'

/** 导出的 JSON Schema 对象结构。 */
type Schema = Record<string, unknown>

/**
 * 提取包内具名文档类型的导出名称。
 * @param type TypeScript 类型节点
 */
function namedType(type: ts.Type): string | undefined {
  const symbol = type.aliasSymbol ?? type.symbol
  if (!symbol || !/^[A-Z][a-zA-Z0-9]*$/.test(symbol.name)) return undefined
  return symbol.declarations?.some((d) =>
    d.getSourceFile().fileName.includes('/packages/'),
  )
    ? symbol.name
    : undefined
}

/**
 * 将字面量或基础类型转换为 JSON Schema 片段。
 * @param type TypeScript 类型节点
 * @param checker 类型检查器
 */
function primitive(type: ts.Type, checker: ts.TypeChecker): Schema | undefined {
  if (type.isStringLiteral() || type.isNumberLiteral())
    return { const: type.value }
  if (type.flags & ts.TypeFlags.BooleanLiteral)
    return { const: checker.typeToString(type) === 'true' }
  for (const [flag, name] of [
    [ts.TypeFlags.String, 'string'],
    [ts.TypeFlags.Number, 'number'],
    [ts.TypeFlags.Boolean, 'boolean'],
    [ts.TypeFlags.Null, 'null'],
  ] as const) {
    if (type.flags & flag) return { type: name }
  }
  return undefined
}

/** 将 TypeScript 类型结构转换为含共享定义的 JSON Schema。 */
class SchemaWriter {
  readonly definitions: Record<string, Schema> = {}
  /**
   * 初始化 Schema 写入器。
   * @param checker 类型检查器
   */
  constructor(private readonly checker: ts.TypeChecker) {}
  /**
   * 导出指定类型的 JSON Schema 或共享引用。
   * @param type TypeScript 类型节点
   */
  schema(type: ts.Type): Schema {
    const name = namedType(type)
    if (!name) return this.expand(type)
    if (!(name in this.definitions)) {
      this.definitions[name] = {}
      this.definitions[name] = this.expand(type)
    }
    return { $ref: '#/$defs/' + name }
  }
  /**
   * 展开类型节点为对应的 JSON Schema 描述。
   * @param type TypeScript 类型节点
   */
  private expand(type: ts.Type): Schema {
    const value = primitive(type, this.checker)
    if (value) return value
    if (type.isUnion())
      return {
        anyOf: type.types
          .filter((v) => !(v.flags & ts.TypeFlags.Undefined))
          .map((v) => this.schema(v)),
      }
    if (type.isIntersection())
      return { allOf: type.types.map((v) => this.schema(v)) }
    if (this.checker.isTupleType(type) || this.checker.isArrayType(type))
      return this.array(type as ts.TypeReference)
    if (type.flags & ts.TypeFlags.Object) return this.object(type)
    return { description: this.checker.typeToString(type) }
  }
  /**
   * 导出数组或元组类型的 JSON Schema。
   * @param type 数组或元组类型引用
   */
  private array(type: ts.TypeReference): Schema {
    const args = this.checker.getTypeArguments(type)
    if (this.checker.isTupleType(type))
      return { type: 'array', prefixItems: args.map((v) => this.schema(v)) }
    return { type: 'array', items: args[0] ? this.schema(args[0]) : {} }
  }
  /**
   * 导出对象类型的属性、必填项与索引签名。
   * @param type 对象类型节点
   */
  private object(type: ts.Type): Schema {
    const properties: Record<string, Schema> = {}
    const required: string[] = []
    for (const prop of this.checker.getPropertiesOfType(type)) {
      const node = prop.valueDeclaration ?? prop.declarations?.[0]
      if (!node) continue
      const description = ts.displayPartsToString(
        prop.getDocumentationComment(this.checker),
      )
      properties[prop.name] = {
        ...this.schema(this.checker.getTypeOfSymbolAtLocation(prop, node)),
        ...(description ? { description } : {}),
      }
      if (!(prop.flags & ts.SymbolFlags.Optional)) required.push(prop.name)
    }
    const index = this.checker.getIndexTypeOfType(type, ts.IndexKind.String)
    return {
      type: 'object',
      properties,
      required,
      ...(index ? { additionalProperties: this.schema(index) } : {}),
    }
  }
}

/** 创建文档类型 Schema 读取器，按根类型名独立导出结构定义。 */
export function createDocumentSchemaReader() {
  const options: ts.CompilerOptions = {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    strict: true,
    skipLibCheck: true,
  }
  const host = ts.createCompilerHost(options)
  const readSource = host.getSourceFile
  const sources = new Map<string, ts.SourceFile>()
  host.getSourceFile = (file, target, onError, fresh) => {
    const cached = sources.get(file)
    if (cached && !fresh) return cached
    const source = readSource(file, target, onError, fresh)
    if (source) sources.set(file, source)
    return source
  }
  return (file: string, root: string): Schema => {
    const path = resolve(file)
    const program = ts.createProgram([path], options, host)
    return schemaFromProgram(program, path, root)
  }
}

/**
 * 从编译程序提取指定根类型的 JSON Schema 及共享定义。
 * @param program TypeScript 编译程序
 * @param path 目标源文件路径
 * @param root 根类型名称
 */
function schemaFromProgram(
  program: ts.Program,
  path: string,
  root: string,
): Schema {
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(path)
  const decl = source?.statements.find(
    (n) =>
      (ts.isInterfaceDeclaration(n) || ts.isTypeAliasDeclaration(n)) &&
      n.name.text === root,
  )
  if (!decl) throw new Error('找不到文档类型 ' + root)
  const writer = new SchemaWriter(checker)
  return {
    ...writer.schema(checker.getTypeAtLocation(decl)),
    $defs: writer.definitions,
  }
}
