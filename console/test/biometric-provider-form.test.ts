/**
 * The provider form is generated from the provider's JSON Schema (implement/30 P2). The Prism schema
 * below is what biometric-service serves (printed by its test/prism.test.ts).
 */
import { describe, expect, it } from 'vitest'

import { providerForm, providerFormSchema } from '../src/features/portal/biometrics.schemas'

const prismSchema = {
  type: 'object',
  properties: {
    baseUrl: { type: 'string', format: 'uri', title: 'Prism server URL', description: 'Where 12id reaches Prism.', examples: ['https://prism.bank.example'] },
    deviceBaseUrl: { title: 'Prism URL for phones', description: 'Leave empty to use the server URL.', anyOf: [{ type: 'string', const: '' }, { type: 'string', format: 'uri' }] },
    clientId: { type: 'string', minLength: 1, maxLength: 200, title: 'Client id' },
    clientSecret: { type: 'string', minLength: 1, maxLength: 500, title: 'Client secret', description: 'Stored encrypted and never shown again.', writeOnly: true },
    locale: { default: 'en', title: 'Language on the phone', optionLabels: { en: 'English', bn: 'Bangla' }, type: 'string', enum: ['en', 'bn'] },
  },
  required: ['baseUrl', 'clientId', 'clientSecret', 'locale'],
  additionalProperties: false,
}

const prism = providerForm({
  id: 'prism',
  displayName: 'Prism face verification',
  configSchema: prismSchema,
  captureModule: { provider: 'prism', minVersion: 1 },
  recommendedThresholds: { minLivenessScore: 75, minMatchScore: 60 },
})

const aws = providerForm({
  id: 'aws-rekognition',
  displayName: 'AWS Rekognition Face Liveness',
  configSchema: {
    type: 'object',
    properties: { region: { type: 'string', enum: ['ap-south-1'] }, roleArn: { type: 'string', title: 'IAM role ARN' } },
    required: ['region', 'roleArn'],
  },
  captureModule: { provider: 'aws-rekognition', minVersion: 1 },
})

describe('providerForm', () => {
  it('marks the write-only field secret, and required fields without a default', () => {
    const byKey = Object.fromEntries(prism.fields.map((f) => [f.key, f]))
    expect(prism.fields.map((f) => f.key)).toEqual(['baseUrl', 'deviceBaseUrl', 'clientId', 'clientSecret', 'locale'])
    expect(byKey.clientSecret).toMatchObject({ secret: true, required: true })
    expect(byKey.baseUrl).toMatchObject({ secret: false, required: true, placeholder: 'https://prism.bank.example' })
    expect(byKey.deviceBaseUrl).toMatchObject({ required: false, options: null })
    expect(byKey.locale).toMatchObject({ required: false, default: 'en', options: [{ value: 'en', label: 'English' }, { value: 'bn', label: 'Bangla' }] })
  })

  it('passes the recommended thresholds through, null when the provider has none', () => {
    expect(prism.recommendedThresholds).toEqual({ minLivenessScore: 75, minMatchScore: 60 })
    expect(aws.recommendedThresholds).toBeNull()
  })
})

describe('providerFormSchema', () => {
  const config = { baseUrl: 'https://prism.example', deviceBaseUrl: '', clientId: '12iD-test', clientSecret: '', locale: 'en' }

  it('requires the secret when nothing is stored yet', () => {
    const schema = providerFormSchema({ prism: ['baseUrl', 'clientId', 'clientSecret'] })
    const result = schema.safeParse({ providerId: 'prism', config })
    expect(result.success).toBe(false)
    expect(result.error?.issues.map((i) => i.path)).toEqual([['config', 'clientSecret']])
  })

  it('lets the secret stay empty when one is stored, and an optional field stay empty', () => {
    const schema = providerFormSchema({ prism: ['baseUrl', 'clientId'] })
    expect(schema.safeParse({ providerId: 'prism', config }).success).toBe(true)
  })

  it('checks only the selected provider', () => {
    const schema = providerFormSchema({ prism: ['baseUrl'], 'aws-rekognition': ['region', 'roleArn'] })
    expect(schema.safeParse({ providerId: 'aws-rekognition', config: { region: 'ap-south-1', roleArn: ' ' } }).error?.issues[0]?.path).toEqual(['config', 'roleArn'])
  })
})
