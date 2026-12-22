import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { LiftedRuledPcurve } from '../../../src/brep/pcurves/lifted-ruled-pcurve-projection.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { BsplineCurveProjection } from '../../../src/brep/surfaces/bspline/projection/curve-projection.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const referenceBuild = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print: () => {},
    printErr: () => {}
})

/** Creates a multi-turn pcurve with variable axial slope and an optional rational weight vector. */
function makeCurve(weights) {
    return {
        type: 'bspline_curve',
        degree: 3,
        controlPoints: [
            [0.2, 1.3, 0],
            [2.3, -0.8, 0],
            [8.5, 0.25, 0],
            [14.2, 2.9, 0]
        ],
        weights,
        knotVector: [-1, -1, -1, -1, 3, 3, 3, 3],
        domain: [-1, 3]
    }
}

/** Creates an oriented reference analytic frame. */
function makeSurface(type, rotated) {
    return {
        type,
        origin: [4.25, -8, 2.5],
        xAxis: [1, 0, 0],
        yAxis: rotated ? [0, 0, 1] : [0, 1, 0],
        zAxis: rotated ? [0, -1, 0] : [0, 0, 1],
        radius: 2.8,
        semiAngle: 0.375
    }
}

test('ruled curve-on-surface points, derivatives and distance-based refinement agree with the reference', async () => {
    const module = await referenceBuild
    const parameters = [-1, -0.78, 0.27, 1, 2.83, 3]
    const target = [1.9, 2.6, 0.72]
    for (const type of ['cylinder', 'cone']) {
        for (const weights of [null, [0.75, 1.25, 0.85, 1.1]]) {
            const curve = makeCurve(weights)
            for (const rotated of [false, true]) {
                const surface = makeSurface(type, rotated)
                for (const precision of [1e-7, 1e-3]) {
                    const reference = module.TracePlanarCurveProjection({
                        curve: {
                            ...curve,
                            controlPoints: curve.controlPoints.map((p) => p.slice(0, 2)),
                            knots: [-1, 3],
                            multiplicities: [4, 4]
                        },
                        support: surface,
                        lower: -1,
                        upper: 3,
                        point: target,
                        parameters,
                        precision
                    })
                    assert.equal(reference.success, true)
                    for (const [i, parameter] of parameters.entries()) {
                        const sample = reference.evaluations[i]
                        const first = LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, parameter, 1)
                        const second = LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, parameter, 2)
                        assert.deepEqual(LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, parameter, 0).point, sample.d0Point)
                        assert.deepEqual([first.point, first.d1], [sample.d1Point, sample.d1Tangent])
                        assert.deepEqual(second, { point: sample.point, d1: sample.d1, d2: sample.d2 })
                    }
                    const result = LiftedRuledPcurve.projectEndpoints(curve, surface, [target], precision)[0]
                    assert.equal(result.parameter, reference.parameter)
                    assert.deepEqual(result.point, reference.projectedPoint)
                    assert.equal(Math.sqrt(result.distance), reference.distance)
                }
            }
        }
    }
})

test('constant and uniformly weighted pcurves retain the finite reference resolution', async () => {
    const module = await referenceBuild
    const surface = makeSurface('cone', false)
    const point = [1.9, 2.6, 0.72]
    for (const constant of [false, true]) {
        const curve = makeCurve([1.125, 1.125, 1.125, 1.125])
        if (constant) curve.controlPoints = curve.controlPoints.map(() => [0.4, 1.2, 0])
        const reference = module.TracePlanarCurveProjection({
            curve: { ...curve, controlPoints: curve.controlPoints.map((p) => p.slice(0, 2)), knots: [-1, 3], multiplicities: [4, 4] },
            support: surface,
            lower: -1,
            upper: 3,
            point,
            precision: 1e-3
        })
        assert.equal(BsplineCurveProjection.resolveCurveParameterResolution(curve, 1e-7 * 0.01), reference.resolution)
        const projected = LiftedRuledPcurve.projectEndpoints(curve, surface, [point], 1e-3)[0]
        assert.equal(projected.parameter, reference.parameter)
        assert.deepEqual(projected.point, reference.projectedPoint)
    }
})

test('both endpoint searches on one ruled adaptor retain their reference parameter and independent storage', async () => {
    const module = await referenceBuild
    const curve = makeCurve([1, 1.2, 0.9, 1.125])
    const surface = makeSurface('cone', true)
    const targets = [[2, -3, 1], [1, 9, 3], LiftedRuledPcurve.evaluateSurfaceCurve(curve, surface, -1, 0).point]
    const results = LiftedRuledPcurve.projectEndpoints(curve, surface, targets, 0.003)
    for (const [index, target] of targets.entries()) {
        const reference = module.TracePlanarCurveProjection({
            curve: { ...curve, controlPoints: curve.controlPoints.map((p) => p.slice(0, 2)), knots: [-1, 3], multiplicities: [4, 4] },
            support: surface,
            lower: -1,
            upper: 3,
            point: target,
            precision: 0.003
        })
        assert.equal(results[index].parameter, reference.parameter)
        assert.deepEqual(results[index].point, reference.projectedPoint)
    }
    const [left, right] = LiftedRuledPcurve.projectEndpoints(curve, surface, [targets[2], targets[2]], 0.003)
    assert.deepEqual(left, right)
    assert.notEqual(left.point, right.point)
})

/** Creates the same private STEP descriptor scope that owns a transferred pcurve in the importer. */
function withWorkingSource(operation) {
    const data = "ISO-10303-21; HEADER; ENDSEC; DATA; #1=CARTESIAN_POINT('',(1.,0.,0.)); ENDSEC; END-ISO-10303-21;"
    const entity = StepEntityLinker.link(parseStep(data)).entities.get(1)
    return withMeshEvaluationScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() => operation(StepGeometryScope.resolveDescriptor('curve', entity, () => ({ type: 'line' }))))
    )
}

test('private ruled pcurve adaptors retain reference multi-span and rational projections for both endpoints', async () => {
    const module = await referenceBuild
    for (const type of ['cone', 'cylinder']) {
        const surface = makeSurface(type, true)
        for (const weights of [null, [1, 1.2, 0.75, 1.1, 0.9, 1]]) {
            const curve = {
                ...makeCurve(weights),
                controlPoints: [
                    [0.2, 1, 0],
                    [1.3, -0.3, 0],
                    [2.4, 0, 0],
                    [8.2, 2, 0],
                    [11.4, 1.4, 0],
                    [14, 3, 0]
                ],
                knotVector: [-1, -1, -1, -1, 0.7, 0.7, 3, 3, 3, 3]
            }
            const targets = [
                [-2, 0.4, 1],
                [3, 7, -1]
            ]
            const projections = withWorkingSource((source) => LiftedRuledPcurve.projectEndpoints(curve, surface, targets, 0.002, source))
            for (const [i, point] of targets.entries()) {
                const expected = module.TracePlanarCurveProjection({
                    curve: {
                        ...curve,
                        controlPoints: curve.controlPoints.map((p) => p.slice(0, 2)),
                        knots: [-1, 0.7, 3],
                        multiplicities: [4, 2, 4]
                    },
                    support: surface,
                    point,
                    lower: -1,
                    upper: 3,
                    precision: 0.002
                })
                assert.equal(projections[i].parameter, expected.parameter)
                assert.deepEqual(projections[i].point, expected.projectedPoint)
            }
        }
    }
})

test('retained ruled projections honor exact working data, private ownership and independent returned points', () => {
    const curve = makeCurve(null)
    const surface = makeSurface('cylinder', false)
    const targets = [
        [0, 2, 3],
        [1, 3, 2]
    ]
    let calls = 0
    /** Different values on each call distinguish an independent projection from a retained snapshot. */
    function generate() {
        return [{ parameter: ++calls, point: [2, 4, 6], distance: 1 }, null]
    }
    withWorkingSource((source) => {
        /** Queries a pair of endpoints at the supplied working precision. */
        const query = (precision = 1e-7) => PcurveCache.resolveRuledPcurveProjections(source, curve, surface, targets, precision, generate)
        const first = query()
        first[0].point[0] = 123
        assert.deepEqual(query(), [{ parameter: 1, point: [2, 4, 6], distance: 1 }, null])
        targets[0][0] = -0
        assert.equal(query()[0].parameter, 2)
        assert.equal(query(1e-3)[0].parameter, 3)
        surface.radius += 1
        assert.equal(query()[0].parameter, 4)
        curve.controlPoints[1][1] += 1
        assert.equal(query()[0].parameter, 5)
        assert.equal(StepMeshingScope.withoutPrivateStepMeshingInputs(query)[0].parameter, 6)
        assert.equal(query()[0].parameter, 5)
    })
})
