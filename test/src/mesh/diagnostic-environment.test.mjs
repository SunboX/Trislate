import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { hasDiagnosticFlag } from '../../../src/runtime/data-utils.mjs'
import { WireCombinations } from '../helpers/wire-combinations.mjs'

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

test('an import does not read the whole environment again for each edge', async (t) => {
    const original = process.env
    t.after(() => {
        process.env = original
    })
    let listings = 0
    process.env = new Proxy(original, {
        /**
         * Counts how often all names are read.
         * @param {object} target Environment.
         * @returns {(string|symbol)[]} Names of all variables.
         */
        ownKeys(target) {
            listings += 1
            return Reflect.ownKeys(target)
        }
    })
    const counts = []
    for (const teeth of [3, 3, 30]) {
        listings = 0
        const { bytes } = WireCombinations.step('sphere', 'cap with steps', { teeth })
        assert.equal((await ReadStepFile(bytes, null)).success, true)
        counts.push(listings)
    }
    assert.ok(counts[2] <= counts[1], `${counts}`)
    // A flag counts outside of an import, where a test sets it for a single call.
    assert.equal(StepMeshingScope.isTracing('TRACE_CAD_EXAMPLE'), false)
    process.env.TRACE_CAD_EXAMPLE = '1'
    assert.equal(StepMeshingScope.isTracing('TRACE_CAD_EXAMPLE'), true)
    StepMeshingScope.withPrivateStepMeshingInputs(() => assert.equal(StepMeshingScope.isTracing('TRACE_CAD_EXAMPLE'), true))
    delete process.env.TRACE_CAD_EXAMPLE
    StepMeshingScope.withPrivateStepMeshingInputs(() => assert.equal(StepMeshingScope.isTracing('TRACE_CAD_EXAMPLE'), false))
})
