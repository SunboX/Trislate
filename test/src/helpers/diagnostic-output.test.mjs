import assert from 'node:assert/strict'
import test from 'node:test'
import { geometryKind, startsWithEvent } from './diagnostic-output.mjs'

test('diagnostic event selection keeps the complete event name and optional fields', () => {
    const line = 'ENGINE_FACE_ORIENTATION|stage=single|outer=1'
    assert.ok(startsWithEvent(line, 'FACE_ORIENTATION|'))
    assert.ok(startsWithEvent(line, 'FACE_ORIENTATION|stage=single|'))
    assert.equal(startsWithEvent(line, 'ORIENTATION|'), false)
    assert.equal(startsWithEvent(line, 'FACE_ORIENTATION|stage=multiple|'), false)
    assert.equal(startsWithEvent('LOG|ENGINE_FACE_ORIENTATION|', 'FACE_ORIENTATION|'), false)
    assert.equal(startsWithEvent('_FACE_ORIENTATION|', 'FACE_ORIENTATION|'), false)
})

test('geometric type comparisons use the type component of a qualified label', () => {
    assert.equal(geometryKind('Surface_Cylinder'), 'Cylinder')
    assert.equal(geometryKind('Circle'), 'Circle')
    assert.equal(geometryKind(null), undefined)
})
