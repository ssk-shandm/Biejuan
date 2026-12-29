import type { ValidationResult } from './converter/types'

export type SchemaError = { instancePath?: string; message?: string; keyword?: string }
type SchemaValidator = ((value: unknown) => boolean) & { errors?: SchemaError[] | null }

let schemaValidator: SchemaValidator | null = null

export async function getSchemaValidator(outputSchema?: unknown): Promise<SchemaValidator> {
  if (schemaValidator) return schemaValidator
  if (!outputSchema) throw new Error('题库 Schema 尚未加载。')
  const { default: Ajv2020 } = await import('ajv/dist/2020')
  const ajv = new Ajv2020({ allErrors: true, strict: false })
  schemaValidator = ajv.compile(outputSchema) as unknown as SchemaValidator
  return schemaValidator
}

export async function validateQuestionBank(value: unknown, outputSchema?: unknown): Promise<ValidationResult> {
  const validator = await getSchemaValidator(outputSchema)
  const valid = validator(value)
  return { valid, errors: valid ? '' : formatSchemaErrors(validator.errors) }
}

export function formatSchemaErrors(errors: SchemaError[] | null | undefined) {
  return errors?.length
    ? errors.slice(0, 20).map((error, index) => `${index + 1}. ${error.instancePath || '/'} ${error.message || error.keyword || '校验失败'}`).join('\n')
    : '未知 Schema 错误'
}
