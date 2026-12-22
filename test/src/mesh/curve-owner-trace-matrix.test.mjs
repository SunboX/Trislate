import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { BsplineOwnerTolerance } from '../../../src/mesh/sampler/bspline/owner-tolerance.mjs'
import { BsplineRailSampling } from '../../../src/mesh/sampler/bspline/rails/sampling-core.mjs'
import { CircularRailSampling } from '../../../src/mesh/sampler/bands/circular-rail-parameters.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { resolveFaceRepairSettings } from '../../../src/mesh/sampler/wires/face-topology-repair-precision.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildMultiwireBsplineFixture } from '../helpers/multiwire-bspline-fixture.mjs'
import { buildNearClosedSplineSupportFixture } from '../helpers/near-closed-spline-support-fixture.mjs'
import { buildPeriodicBsplineStoredPcurvesFixture } from '../helpers/periodic-bspline-stored-pcurves-fixture.mjs'
import { buildPlanarSplineFixture } from '../helpers/reference-trim-variants-fixture.mjs'
import { buildSharedCirclePlanarCylinderFixture } from '../helpers/shared-circle-planar-cylinder-fixture.mjs'
import { buildSharedSphereCylinderFixture } from '../helpers/shared-sphere-cylinder-fixture.mjs'
import { buildSteppedSleeveFixture } from '../helpers/stepped-sleeve-fixture.mjs'
import { resolvePlate } from '../helpers/planar-plate-fixtures.mjs'
import { captureProductionCurveSampling } from './reference-pure-spline-replay-test-helpers.mjs'
import { getRootFaces } from './surface-sampler-test-helpers.mjs'
import { generatedIds, meshingReaders, sharedArcCap } from './reference-meshing-trace-parity.helpers.mjs'

const { diagnostic } = await meshingReaders()

/**
 * Records the original adaptive walk without requesting a separate single-face remesh.
 * @param {Uint8Array} bytes Generated STEP document with one free shape.
 * @returns {{trace:object,faces:object[],settings:object}} Original edge records and independently resolved owners.
 */
function captureOwners(bytes) {
    const { linked, semantic } = resolvePlate(bytes)
    const { faces, settings } = getRootFaces(linked, semantic)
    const result = diagnostic.ReadStepFileWithTrace(bytes, null, {
        faceIds: generatedIds(bytes),
        edgeIds: generatedIds(bytes, 'EDGE_CURVE'),
        recordOriginalMeshingPass: true,
        traceFullShape: true,
        traceOnly: true,
        recordPcurvePolygons: true,
        recordControlIterationReplay: false,
        recordSurfaceNodeReplay: false,
        recordControlNodeDecisions: false,
        recordControlIterationTriangulations: false,
        recordFrontierNodeReplay: false
    })
    assert.equal(result.success, true)
    assert.ok(result.trace.faces.length && result.trace.edges.length)
    return { trace: result.trace, faces, settings }
}

for (const [family, bytes] of [
    ['reversed planar splines', buildPlanarSplineFixture({ lineCount: 4, reverseWire: true, reversed: true })],
    ['extruded rational rails', buildBsplineExtrusionWireFixture({ rational: true }).bytes],
    ['extruded quadratic rails', buildBsplineExtrusionWireFixture({ degree: 2 }).bytes],
    ['curved interior wires', buildMultiwireBsplineFixture()],
    ['transposed near-closure', buildNearClosedSplineSupportFixture({ transpose: true, gap: 0.00002 })],
    ['split periodic rails', buildPeriodicBsplineStoredPcurvesFixture({ uvSwapped: true })]
]) {
    test(`adaptive parameter walk and every retained edge node for ${family}`, () => {
        const { trace, faces, settings } = captureOwners(bytes)
        let walks = 0
        let curvedSteps = 0
        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            const emitted = trace.faces.find((f) => f.faceId === face.id)
            assert.ok(emitted)
            for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                // Periodic inner wires can use multiple projected owners. This capture
                // compares the single tangential walk on each unbranched spline rail.
                if (curve.type !== 'bspline_curve' || edge.pcurve) {
                    continue
                }
                const original = trace.edges.find((record) => record.edgeId === edge.id)
                if (!original?.stepEstimates.length) {
                    continue
                }
                const walk = captureProductionCurveSampling(face.id, edge, surface, settings)
                walks++
                assert.equal(walk.stepEstimates.length, original.stepEstimates.length)
                for (const [index, step] of walk.stepEstimates.entries()) {
                    const expected = original.stepEstimates[index]
                    for (const field of [
                        'parameter',
                        'tangent',
                        'secondDerivative',
                        'tangentLength',
                        'secondDerivativeLength',
                        'crossMagnitude',
                        'curvatureMagnitude',
                        'notDone'
                    ]) {
                        assert.deepEqual(step[field], expected[field], `edge ${edge.id} step ${index} ${field}`)
                    }
                    // Straight segments report their fallback stride after the derivative callback.
                    if (!step.notDone) {
                        assert.equal(step.step, expected.step)
                        curvedSteps++
                    }
                }
                const samples = BsplineRailSampling.sampleCurveOnSurfaceBsplineEdgeSamples(edge, surface, settings)
                const physical = edge.curveMatchesEdgeOrientation === false ? samples.toReversed() : samples
                const polygon = emitted.edgePolygons.find((candidate) => candidate.edgeId === edge.id)
                assert.ok(polygon)
                assert.deepEqual(
                    physical.map(({ parameter }) => parameter),
                    polygon.parameters
                )
                assert.deepEqual(
                    physical.map(({ position }) => position),
                    polygon.nodes.map((index) => emitted.points[index])
                )
            }
        }
        assert.ok(walks >= 2)
        assert.ok(curvedSteps > 0)
    })
}

for (const [family, bytes] of [
    ['split planar return', sharedArcCap(6, 1.79).bytes],
    [
        'rotated sleeve',
        buildSteppedSleeveFixture({
            sections: [
                [4, 2],
                [5.3, 1.75]
            ],
            bore: 1.55,
            phase: 0,
            placement: { permutation: [2, 0, 1] }
        })
    ],
    ['planar companion', buildSharedCirclePlanarCylinderFixture()],
    ['spherical companion', buildSharedSphereCylinderFixture({ splitArc: true })]
]) {
    test(`circle parameter origins and directed cylinder slopes on a ${family}`, () => {
        const { trace, faces, settings } = captureOwners(bytes)
        let checked = 0
        for (const face of faces) {
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            if (surface.type !== 'cylinder') {
                continue
            }
            for (const edge of face.bounds.flatMap((bound) => bound.edges).filter((candidate) => candidate.curveType === 'CIRCLE')) {
                // Shared arcs have one producer. The diagnostic pcurve belongs to that
                // producer, while the other owner sees the same physical polygon.
                const expected = trace.edges.find((candidate) => candidate.edgeId === edge.id)
                assert.ok(expected)
                if (expected.faceId !== face.id) {
                    assert.ok(expected.faceIds.includes(face.id))
                    continue
                }
                const curve = AnalyticGeometry.describeCurve(edge.curve)
                const range = CircularRailSampling.resolveTransferredEdgeRange(edge, curve)
                const domain = [range.startParameter, range.endParameter].sort((a, b) => a - b)
                const actual = CylinderEndpointPcurve.buildOrderedPcurve(curve, surface, domain, settings)
                assert.ok(expected?.hasPCurveLine)
                assert.equal(actual.type, 'line')
                // Endpoint projection and inverse rotation can differ by one rounding step at the seam.
                for (const [axis, value] of expected.pcurveLineLocation.entries()) {
                    assert.ok(Math.abs(value - actual.origin[axis]) < 5e-14)
                }
                assert.deepEqual(actual.direction.slice(0, 2), expected.pcurveLineDirection)
                checked++
            }
        }
        assert.ok(checked >= 2)
    })
}

for (const [family, bytes] of [
    ['sphere and annular shoulders', buildSharedSphereCylinderFixture({ splitArc: true })],
    ['circle shared by a planar cap and cylinder', buildSharedCirclePlanarCylinderFixture()],
    ['rational extrusion', buildBsplineExtrusionWireFixture({ rational: true }).bytes],
    ['spline trims', buildMultiwireBsplineFixture({ reverseCurves: true })]
]) {
    test(`transfer tolerances propagate from curves to adjacent owners on ${family}`, () => {
        const { trace, settings } = captureOwners(bytes)
        for (const expected of trace.edges) {
            const actual = settings.edgeToleranceById.get(expected.edgeId)
            assert.ok(
                Math.abs(actual - expected.edgeTolerance) < 2e-12,
                `edge ${expected.edgeId} measured ${actual}, expected ${expected.edgeTolerance}`
            )
        }
        for (const expected of trace.faces) {
            const actual = settings.faceShapeToleranceById.get(expected.faceId)
            assert.ok(
                Math.abs(actual - expected.maxShapeTolerance) < 2e-12,
                `face ${expected.faceId} measured ${actual}, expected ${expected.maxShapeTolerance}`
            )
        }
    })
}

for (const [linearUnit, scale] of [
    ['millimeter', 1],
    ['inch', 1 / 25.4],
    ['foot', 1 / 304.8]
]) {
    test(`retained spline projections use the same local repair precision at transfer and bounding in ${linearUnit} units`, () => {
        const bytes = buildMultiwireBsplineFixture({ rotate: true, reverseCurves: true })
        const { linked, semantic } = resolvePlate(bytes)
        const face = PlanarTopology.build(linked, semantic.roots[0].representation, { lengthUnitScale: scale }).faces[0]
        const surface = AnalyticGeometry.describeSurface(face.surface.entity)
        const reference = diagnostic.TraceStepTopology(bytes, { linearUnit, faceIds: [face.id] })
        assert.equal(reference.success, true)
        const targets = reference.faces[0].wires.flatMap((wire) => wire.edges)
        const base = { owningFace: face, workingLengthScale: scale, modelPrecision: 1e-7 }
        const bounds = resolveFaceRepairSettings(face, base)
        const meshing = resolveFaceRepairSettings(face, { ...base, lengthUnitScale: scale, repairPrecision: 1e-7 })
        assert.ok(targets.length >= 8)
        for (const edge of face.bounds.flatMap((bound) => bound.edges)) {
            const original = targets.find((record) => record.sourceId === edge.id)
            assert.ok(original)
            const tolerance = BsplineOwnerTolerance.resolve(edge, surface, meshing)
            assert.ok(Number.isFinite(tolerance))
            assert.equal(BsplineOwnerTolerance.resolve(edge, surface, bounds), tolerance)
            assert.equal(Math.max(1e-7, tolerance * scale), original.tolerance)
        }
    })
}
