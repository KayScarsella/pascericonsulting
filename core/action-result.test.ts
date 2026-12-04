import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { err, isErr, isOk, ok } from '@core/action-result'

describe('ActionResult helpers', () => {
  it('ok() yields success without payload data shape for void', () => {
    const result = ok()
    assert.equal(result.ok, true)
    if (isOk(result)) {
      assert.equal(result.data, undefined)
    }
  })

  it('ok(data) carries the payload', () => {
    const result = ok({ role: 'admin' as const })
    assert.equal(result.ok, true)
    assert.deepEqual(result.data, { role: 'admin' })
    assert.equal(isOk(result), true)
    assert.equal(isErr(result), false)
  })

  it('err(message) yields failure', () => {
    const result = err('Non autorizzato')
    assert.equal(result.ok, false)
    assert.equal(result.error, 'Non autorizzato')
    assert.equal(isErr(result), true)
    assert.equal(isOk(result), false)
  })
})
