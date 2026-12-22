import assert from 'node:assert/strict'
import test from 'node:test'
import { hasDiagnosticFlag } from '../../../src/runtime/diagnostic-environment.mjs'

test('projection diagnostics read only matching enumerable flags and observe changes between calls', () => {
    const flags = Object.create({ DEBUG_INHERITED: '1' })
    Object.defineProperty(flags, 'DEBUG_HIDDEN', {
        /** @returns {never} A hidden flag must never be evaluated. */
        get() {
            throw new Error('hidden flag read')
        }
    })
    Object.defineProperty(flags, 'UNRELATED', {
        enumerable: true,
        /** @returns {never} An unrelated setting must never be evaluated. */
        get() {
            throw new Error('unrelated flag read')
        }
    })
    flags.TRACE_REFERENCE = '1'
    flags.TRACE_CAD_WIRE = ''
    assert.equal(hasDiagnosticFlag('TRACE_CAD_', flags), false)
    assert.equal(hasDiagnosticFlag('TRACE_', flags), true)
    flags.TRACE_CAD_WIRE = '17'
    assert.equal(hasDiagnosticFlag('TRACE_CAD_', flags), true)
    delete flags.TRACE_CAD_WIRE
    flags.DEBUG_PCURVE = '1'
    assert.equal(hasDiagnosticFlag('TRACE_CAD_', flags), true)
})
