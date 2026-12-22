import { WorkingExtrusionGeometry } from '../../../src/mesh/sampler/extrusion/working-geometry.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { withExtremaWorkspaceCache } from '../../../src/brep/surfaces/bspline/extrema/extrema-workspace-cache.mjs'
import { BsplineSurfaceExtrema } from '../../../src/brep/surfaces/bspline/extrema/surface-extrema.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import { PcurveProjectionWalk } from '../../../src/mesh/sampler/bspline/projected-pcurves/interpolation-band-matrix.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { retainLinkedStepArguments } from '../../../src/step/linked-entity-ownership.mjs'

/**
 * Creates asymmetric polynomial support geometry without retaining a source model.
 * @returns {object} New extrusion with an open quadratic basis and a finite V interval.
 */
function support() {
    return {
        type: 'linear_extrusion',
        extrusionVector: [0, 0, 1],
        vDomain: [-0.7, 3.1],
        basisCurve: {
            type: 'bspline_curve',
            degree: 2,
            domain: [0, 1],
            knots: [0, 1],
            multiplicities: [3, 3],
            knotVector: [0, 0, 0, 1, 1, 1],
            controlPoints: [
                [-0, 0.2, -0.1],
                [1.3, 0.7, 0.4],
                [2.7, -0.2, 0.9]
            ]
        }
    }
}

/** Converts independent boundary/settings state over one support and length unit. */
function convert(surface, scale = 0.001, height = 0.37) {
    return WorkingExtrusionGeometry.buildExtrusion(surface, [{ position: [1.3, -0, height], uv: [0.2, height] }], {
        lengthUnitScale: scale,
        linearDeflection: 0.03,
        minimumCurveLength: 0.003
    })
}

test('only independent private extrusion projections share the exact working UV', (context) => {
    const extrema = context.mock.method(BsplineSurfaceExtrema, 'projectPointToLinearExtrusionExtrema')
    const newton = context.mock.method(BsplineSurfaceExtrema, 'refinePointToLinearExtrusionFromSeed')
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    const rail = support().basisCurve
    const settings = { lengthUnitScale: 25.4, modelPrecision: 1e-6 }
    /**
     * Projects the rail at an endpoint or an interior station.
     * @param {object} surface Original support whose transfer owns the global projection.
     * @param {number} parameter Position on the source spline.
     * @param {number[]|null} [seed=null] Previous UV for a Newton surface projection continuation.
     * @param {{lengthUnitScale:number, modelPrecision:number}} [options=settings] Transfer units and source precision.
     * @returns {number[]} Source UV with attached working coordinates.
     */
    const project = (surface, parameter, seed = null, options = settings) =>
        PcurveProjectionWalk.resolveWalkUv(surface, rail, parameter, BsplineCurve.evaluatePoint(rail, parameter), seed, options)
    const expected = project(support(), 0)
    const continued = project(support(), 0, expected)
    extrema.mock.resetCalls()
    newton.mock.resetCalls()
    StepMeshingScope.withPrivateStepMeshingInputs(() =>
        StepGeometryScope.withScope(() =>
            withExtremaWorkspaceCache(() => {
                const owner = StepGeometryScope.resolveDescriptor('surface', entity, support)
                project(owner, 0).fill(42)
                const repeated = project(owner, 0)
                assert.deepEqual(repeated, expected)
                assert.deepEqual(WorkingUv.read(repeated, [1, 25.4]), WorkingUv.read(expected, [1, 25.4]))
                assert.equal(extrema.mock.callCount(), 1)

                // Projection from the previous UV can return a different root on the same target.
                const before = newton.mock.callCount()
                assert.deepEqual(project(owner, 0, repeated), continued)
                assert.equal(newton.mock.callCount(), before + 1)
                assert.equal(extrema.mock.callCount(), 1)
                assert.deepEqual(project(owner, 0.5), project(owner, 0.5))
                assert.equal(extrema.mock.callCount(), 2)
                project(owner, 0, null, { ...settings, lengthUnitScale: 1 })
                project(owner, 0, null, { ...settings, modelPrecision: 1e-5 })
                project(support(), 0)
                assert.equal(extrema.mock.callCount(), 5)

                StepMeshingScope.exposeGeometry()
                assert.deepEqual(project(owner, 0), expected)
                assert.deepEqual(project(owner, 0), expected)
                assert.equal(extrema.mock.callCount(), 7)
            })
        )
    )
})

test('owned extrusion conversion shares immutable support while boundary and target settings remain independent', () => {
    const entity = { linkedArgs: retainLinkedStepArguments([]) }
    const expected = convert(support())
    let owned, first
    StepGeometryScope.withScope(() => {
        owned = StepGeometryScope.resolveDescriptor('surface', entity, support)
        first = convert(owned)
        const second = convert(StepGeometryScope.copyForIndependentEvaluation(owned))
        assert.deepEqual(first, expected)
        assert.equal(second.workingSurface, first.workingSurface)
        assert.notEqual(StepGeometryScope.descriptorOwner(first.workingSurface), null)
        assert.throws(() => {
            first.workingSurface.uDomain = [0.1, 0.9]
        }, TypeError)
        const patch = { ...first.workingSurface, uDomain: [0.1, 0.9] }
        assert.equal(StepGeometryScope.descriptorOwner(patch), null)
        assert.deepEqual(convert(owned), expected)
        assert.notEqual(second.workingBoundary, first.workingBoundary)
        assert.notEqual(second.workingBoundary[0].position, first.workingBoundary[0].position)
        assert.notEqual(second.workingSettings, first.workingSettings)
        first.workingBoundary[0].position[2] = 123
        first.workingSettings.linearDeflection = 456
        assert.deepEqual(convert(owned), expected)
        const changedTarget = convert(owned, 0.001, 0.91)
        assert.equal(changedTarget.workingSurface, first.workingSurface)
        assert.notDeepEqual(changedTarget.workingBoundary, second.workingBoundary)
        for (const scale of [1, 25.4]) {
            const scaled = convert(owned, scale)
            assert.notEqual(scaled.workingSurface, first.workingSurface)
            assert.deepEqual(scaled, convert(support(), scale))
        }
    })
    assert.equal(StepGeometryScope.descriptorOwner(first.workingSurface), null)
    owned.basisCurve.controlPoints[1][2] = -0.73
    const changed = convert(owned)
    assert.notEqual(changed.workingSurface, first.workingSurface)
    assert.equal(changed.workingSurface.basisCurve.controlPoints[1][2], -0.73 * 0.001)
    StepGeometryScope.withScope(() => {
        const next = StepGeometryScope.resolveDescriptor('surface', entity, () => owned)
        assert.notEqual(convert(next).workingSurface, first.workingSurface)
    })
})

test('foreign and distinct owned supports cannot borrow another conversion or hide mutable input changes', () => {
    StepGeometryScope.withScope(() => {
        const foreign = support()
        const first = convert(foreign)
        assert.equal(StepGeometryScope.descriptorOwner(first.workingSurface), null)
        assert.notEqual(convert(foreign).workingSurface, first.workingSurface)
        foreign.basisCurve.controlPoints[0][0] = 0.29
        assert.equal(convert(foreign).workingSurface.basisCurve.controlPoints[0][0], 0.29 * 0.001)
        const owned = [0, 1].map(() => StepGeometryScope.resolveDescriptor('surface', { linkedArgs: retainLinkedStepArguments([]) }, support))
        assert.notEqual(convert(owned[0]).workingSurface, convert(owned[1]).workingSurface)
        assert.deepEqual(convert(owned[0]), convert(owned[1]))
    })
})
