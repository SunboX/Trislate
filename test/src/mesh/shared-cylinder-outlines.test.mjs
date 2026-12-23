import assert from 'node:assert/strict'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/step-meshing-scope.mjs'
import { ValidatedCylinderFace } from '../../../src/mesh/sampler/cylinder/validated-face.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import { MeshingPcurveOwner } from '../../../src/mesh/sampler/pcurves/owner-pcurves.mjs'
import { loadFixtureBytes } from '../helpers/fixture-loader.mjs'

/**
 * Cylinder or cone face of an import.
 * @typedef {object} OutlineUse
 * @property {number} requests Number of edges for which the mesher asked.
 * @property {number} projections Number of projections of the complete outline during these requests.
 * @property {Set<string>} kinds Types of its edge curves, followed by `patch` when a cylinder patch supplied the parameter curve.
 */

/**
 * Observes the outlines of cylinder and cone faces during an import. Every splitter runs together with one from a separate projection.
 * @param {import('node:test').TestContext} t Test that restores the observed methods.
 * @returns {{faces: Map<object[][], OutlineUse>, calls: {actual: number[], expected: number[]}[]}} Uses by outline and the results of
 *     all splitters.
 */
function observeOutlines(t) {
    const faces = new Map()
    const calls = []
    const build = t.mock.method(CylinderWirePcurveContext, 'buildContext')
    const resolve = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter
    t.mock.method(MeshingPcurveOwner, 'resolveMeshingOwnerPcurveSplitter', (owner, edgeId, settings) => {
        const before = build.mock.callCount()
        const splitter = resolve(owner, edgeId, settings)
        if (!faces.has(owner.faceBoundEdges)) {
            const kinds = owner.faceBoundEdges.flat().map((edge) => edge.curveType + (edge.composedCylinderPcurve ? ' patch' : ''))
            faces.set(owner.faceBoundEdges, { requests: 0, projections: 0, kinds: new Set(kinds) })
        }
        const use = faces.get(owner.faceBoundEdges)
        use.requests += 1
        use.projections += build.mock.callCount() - before
        const separate = StepMeshingScope.withoutPrivateStepMeshingInputs(() => resolve(owner, edgeId, { ...settings }))
        assert.equal(typeof splitter, typeof separate)
        return (
            splitter &&
            ((parameters, ...inputs) => {
                const expected = separate(parameters.slice(), ...inputs)
                const actual = splitter(parameters, ...inputs)
                // The mesher adds further nodes to the returned array.
                calls.push({ actual: actual.slice(), expected })
                return actual
            })
        )
    })
    return { faces, calls }
}

for (const [name, kinds] of [
    ['cylinder.step', ['CIRCLE patch', 'B_SPLINE_CURVE_WITH_KNOTS patch']],
    ['cylinder-window.step', ['CIRCLE patch', 'B_SPLINE_CURVE_WITH_KNOTS patch', 'LINE patch']],
    ['seamed-cone.step', ['CIRCLE', 'LINE']],
    ['sphere-cylinder.step', ['CIRCLE', 'LINE']]
]) {
    test(`the edges of ${name} share the outline of their face`, async (t) => {
        const { faces, calls } = observeOutlines(t)
        const { success } = await ReadStepFile(await loadFixtureBytes(`test/testfiles/step-scenes/${name}`), null)
        assert.equal(success, true)
        const uses = [...faces.values()].filter(({ requests }) => requests > 1)
        assert.ok(uses.length > 0)
        for (const use of uses) {
            assert.deepEqual([...use.kinds].sort(), kinds.toSorted())
            assert.ok(use.projections <= 1, `${use.projections} projections for ${use.requests} edges`)
        }
        assert.ok(calls.length > 1)
        for (const { actual, expected } of calls) {
            assert.deepEqual(actual, expected)
        }
    })
}

for (const name of ['cylinder-window.step', 'pulley.step', 'seamed-cone.step', 'sphere-cylinder.step', 'taper-neck.step']) {
    test(`the checks of finished outlines use the diagnostic flags of the operation in ${name}`, async (t) => {
        /** @type {('check'|'projection')[]} */
        const running = []
        const queries = { check: 0, projection: 0 }
        /**
         * Notes how long a method runs.
         * @param {object} owner Class with the static method.
         * @param {string} method Name of the method.
         * @param {'check'|'projection'} kind Whether it checks a finished outline or projects a new one.
         * @returns {void}
         */
        function observe(owner, method, kind) {
            const run = owner[method]
            t.mock.method(owner, method, (...inputs) => {
                running.push(kind)
                try {
                    return run(...inputs)
                } finally {
                    running.pop()
                }
            })
        }
        for (const method of Object.getOwnPropertyNames(ValidatedCylinderFace)) {
            if (typeof ValidatedCylinderFace[method] === 'function') {
                observe(ValidatedCylinderFace, method, 'check')
            }
        }
        observe(MeshingPcurveOwner, 'resolveMeshingOwnerPcurveSplitter', 'check')
        observe(CylinderWirePcurveContext, 'buildContext', 'projection')
        const isTracing = CylinderWirePcurveContext.isWireProjectionTracing
        t.mock.method(CylinderWirePcurveContext, 'isWireProjectionTracing', () => {
            queries[running.at(-1)] += 1
            return isTracing()
        })
        const { success } = await ReadStepFile(await loadFixtureBytes(`test/testfiles/step-scenes/${name}`), null)
        assert.equal(success, true)
        // Only a new projection asks for flags that may have changed since the operation began.
        assert.equal(queries.check, 0)
    })
}

test('an active diagnostic flag projects every outline again and leaves the mesh as it is', async (t) => {
    const bytes = await loadFixtureBytes('test/testfiles/step-scenes/cylinder-window.step')
    const plain = observeOutlines(t)
    const expected = await ReadStepFile(bytes, null)
    assert.equal(expected.success, true)
    t.mock.restoreAll()

    process.env.TRACE_CAD_TEST = '1'
    t.after(() => {
        delete process.env.TRACE_CAD_TEST
    })
    const traced = observeOutlines(t)
    assert.deepEqual(await ReadStepFile(bytes, null), expected)
    const [[use], [tracedUse]] = [plain, traced].map(({ faces }) => [...faces.values()])
    assert.equal(tracedUse.requests, use.requests)
    assert.ok(use.projections <= 1)
    assert.equal(tracedUse.projections, tracedUse.requests)
})
