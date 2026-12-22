import assert from 'node:assert/strict'
import test from 'node:test'
import {
    registerDerivedProjectionSupport,
    resolveExtremaWorkspace,
    withExtremaWorkspaceCache
} from '../../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'
import { BsplinePcurveWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/projection-walk.mjs'

/**
 * Creates a small rational support whose scaled copies are distinct descriptors with equal values.
 * @returns {object} B-spline surface descriptor in document units.
 */
function surfaceFor() {
    return {
        type: 'bspline_surface',
        uDegree: 1,
        vDegree: 1,
        uDomain: [0, 1],
        vDomain: [0, 1],
        uKnotVector: [0, 0, 1, 1],
        vKnotVector: [0, 0, 1, 1],
        controlPoints: [
            [
                [0, 0, 0],
                [0, 3, 0]
            ],
            [
                [2, 0, 0],
                [2, 3, 1]
            ]
        ],
        weights: [
            [1, 0.8],
            [1.2, 1]
        ]
    }
}

/**
 * Scales every pole like the reference working conversion.
 * @param {object} surface Source descriptor.
 * @param {number} scale Working-unit factor.
 * @returns {object} Fresh scaled descriptor.
 */
function scaled(surface, scale) {
    return { ...surface, controlPoints: surface.controlPoints.map((row) => row.map((point) => point.map((value) => value * scale))) }
}

/**
 * Runs a check inside the private import scopes that own a synthetic STEP support.
 * @param {(source: object) => void} check Receives the unobserved source surface.
 * @returns {void}
 */
function withPrivateSupport(check) {
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            withExtremaWorkspaceCache(() => {
                const entity = { linkedArgs: retainLinkedStepArguments([]) }
                const source = StepGeometryScope.resolveDescriptor('surface', entity, () => surfaceFor())
                assert.ok(StepMeshingScope.getUnobservedGeometryState(source))
                check(source)
            })
        )
    )
}

test('registered working conversions of one unobserved support share a grid by conversion identity', () => {
    const u = [0, 0.5, 1]
    const v = [0, 1]
    withPrivateSupport((source) => {
        let builds = 0
        /** @returns {{data: Float64Array}} Distinguishable grid storage. */
        const build = () => ({ data: new Float64Array([++builds]) })
        const first = registerDerivedProjectionSupport(source, scaled(source, 25.4), 'bspline-projection-working:25.4')
        const second = registerDerivedProjectionSupport(source, scaled(source, 25.4), 'bspline-projection-working:25.4')
        assert.notEqual(first, second)
        const grid = resolveExtremaWorkspace(first, u, v, build)
        assert.equal(resolveExtremaWorkspace(second, u, v, build), grid)
        assert.equal(resolveExtremaWorkspace(second, u.slice(), v.slice(), build), grid)
        assert.notEqual(resolveExtremaWorkspace(second, [-0, 0.5, 1], v, build), grid)
        const inch = registerDerivedProjectionSupport(source, scaled(source, 2.54), 'bspline-projection-working:2.54')
        assert.notEqual(resolveExtremaWorkspace(inch, u, v, build), grid)
        // The source itself and an unregistered equal copy keep their exact encodings.
        assert.notEqual(resolveExtremaWorkspace(source, u, v, build), grid)
        const unregistered = scaled(source, 25.4)
        const exact = resolveExtremaWorkspace(unregistered, u, v, build)
        assert.equal(resolveExtremaWorkspace(structuredClone(unregistered), u, v, build), exact)
        assert.equal(builds, 5)
        // Publishing the source ends the conversion identity: the copy is encoded with its own values.
        StepMeshingScope.exposeGeometry()
        assert.equal(resolveExtremaWorkspace(first, u, v, build), exact)
        assert.equal(builds, 5)
    })
})

test('derived support registration is a no-op outside a workspace scope or for observed sources', () => {
    const source = surfaceFor()
    const working = scaled(source, 25.4)
    assert.equal(registerDerivedProjectionSupport(source, working, 'bspline-projection-working:25.4'), working)
    withExtremaWorkspaceCache(() => {
        let builds = 0
        /** @returns {{data: Float64Array}} Distinguishable grid storage. */
        const build = () => ({ data: new Float64Array([++builds]) })
        const registered = registerDerivedProjectionSupport(source, working, 'bspline-projection-working:25.4')
        assert.equal(registered, working)
        const grid = resolveExtremaWorkspace(registered, [0, 1], [0, 1], build)
        assert.equal(resolveExtremaWorkspace(scaled(source, 25.4), [0, 1], [0, 1], build), grid)
        assert.equal(builds, 1)
    })
})

test('the projection working geometry registers its scaled support under the conversion of its factor', () => {
    withPrivateSupport((source) => {
        const curve = {
            type: 'bspline_curve',
            degree: 1,
            domain: [0, 1],
            knotVector: [0, 0, 1, 1],
            controlPoints: [
                [0, 0, 0],
                [1, 1, 0]
            ]
        }
        const first = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, source, { lengthUnitScale: 25.4 })
        const second = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, source, { lengthUnitScale: 25.4 })
        assert.equal(first.surface, second.surface, 'the scope retains one derived support per conversion')
        assert.deepStrictEqual(first.surface.controlPoints, scaled(source, 25.4).controlPoints)
        let builds = 0
        /** @returns {{data: Float64Array}} Distinguishable grid storage. */
        const build = () => ({ data: new Float64Array([++builds]) })
        const grid = resolveExtremaWorkspace(first.surface, [0, 1], [0, 1], build)
        const manual = registerDerivedProjectionSupport(source, scaled(source, 25.4), 'bspline-projection-working:25.4')
        assert.equal(resolveExtremaWorkspace(manual, [0, 1], [0, 1], build), grid)
        assert.equal(builds, 1)
        const unscaled = BsplinePcurveWalk.resolveProjectedPcurveWorkingGeometry(curve, source, { lengthUnitScale: 1 })
        assert.equal(unscaled.surface, source)
    })
})
