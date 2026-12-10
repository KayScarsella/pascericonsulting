import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  EUDR_DDS_REMOVED_QUESTION_IDS,
  EUDR_DDS_REQUIRED_QUESTION_IDS,
  EUDR_Q_CHAIN_COMPLEXITY,
  EUDR_Q_NUM_PAESE,
  EUDR_SPEC_PAESE_GRID_QUESTION_ID,
} from '@/lib/eudr-question-ids'
import {
  determineEudrDdsType,
  parseEudrChainComplexity,
} from '@/lib/eudr-dds-determination'

type Fixture = {
  required: { key: keyof typeof EUDR_DDS_REQUIRED_QUESTION_IDS; id: string }[]
  intentionallyRemoved: { key: keyof typeof EUDR_DDS_REMOVED_QUESTION_IDS; id: string }[]
}

const fixturePath = join(
  dirname(fileURLToPath(import.meta.url)),
  'fixtures/eudr-dds-required-questions.json'
)
const fixture = JSON.parse(readFileSync(fixturePath, 'utf8')) as Fixture

test('DDS required question ids stay pinned to fixture (anti-delete)', () => {
  assert.equal(fixture.required.length, 2)
  for (const row of fixture.required) {
    assert.equal(
      EUDR_DDS_REQUIRED_QUESTION_IDS[row.key],
      row.id,
      `EUDR_DDS_REQUIRED_QUESTION_IDS.${row.key} must match fixture`
    )
  }
  assert.equal(EUDR_DDS_REQUIRED_QUESTION_IDS.CHAIN_COMPLEXITY, EUDR_Q_CHAIN_COMPLEXITY)
  assert.equal(EUDR_DDS_REQUIRED_QUESTION_IDS.SPEC_PAESE_GRID, EUDR_SPEC_PAESE_GRID_QUESTION_ID)
})

test('intentionally removed num-paesi id stays documented and unused as constant', () => {
  const removed = fixture.intentionallyRemoved.find((r) => r.key === 'NUM_PAESI_EXTRA_UE')
  assert.ok(removed)
  assert.equal(EUDR_DDS_REMOVED_QUESTION_IDS.NUM_PAESI_EXTRA_UE, removed!.id)
  assert.equal(EUDR_Q_NUM_PAESE, null)
  assert.ok(
    !Object.values(EUDR_DDS_REQUIRED_QUESTION_IDS).includes(removed!.id),
    'removed num-paesi must not be a required DDS key'
  )
})

test('parseEudrChainComplexity: current select values', () => {
  assert.equal(parseEudrChainComplexity('semplice'), 'semplice')
  assert.equal(parseEudrChainComplexity('non_semplice'), 'non_semplice')
  assert.equal(parseEudrChainComplexity(''), null)
  assert.equal(parseEudrChainComplexity(null), null)
})

test('parseEudrChainComplexity: legacy numeric answers on same question id', () => {
  assert.equal(parseEudrChainComplexity('1'), 'semplice')
  assert.equal(parseEudrChainComplexity('3'), 'semplice')
  assert.equal(parseEudrChainComplexity('4'), 'non_semplice')
  assert.equal(parseEudrChainComplexity('11'), 'non_semplice')
})

test('semplificata requires explicit RB code (empty risk list → standard)', () => {
  const type = determineEudrDdsType({
    chainComplexity: 'semplice',
    countryCount: 1,
    countryRiskCodes: [],
    isRiskTrascurabile: true,
  })
  assert.equal(type, 'standard')
})

test('missing chain complexity (deleted/unanswered) → standard', () => {
  const type = determineEudrDdsType({
    chainComplexity: null,
    countryCount: 1,
    countryRiskCodes: ['RB'],
    isRiskTrascurabile: true,
  })
  assert.equal(type, 'standard')
})

test('missing countries from grid (count 0) → standard', () => {
  const type = determineEudrDdsType({
    chainComplexity: 'semplice',
    countryCount: 0,
    countryRiskCodes: [],
    isRiskTrascurabile: true,
  })
  assert.equal(type, 'standard')
})
