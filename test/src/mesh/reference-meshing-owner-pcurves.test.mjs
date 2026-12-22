import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { MeshingPcurveOwner } from '../../../src/mesh/sampler/pcurves/meshing-owner-pcurves.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { EdgePointAccess } from '../../../src/mesh/sampler/sampling/overrides/edge-point-access.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { TangentialDeflection } from '../../../src/mesh/sampler/bspline/rails/tangential-deflection.mjs'
import { ProjectedPcurveEvaluation } from '../../../src/mesh/sampler/bspline/projected-pcurves/iso-pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'
import { buildRetainedPcurveEvaluation } from '../../../src/mesh/sampler/pcurves/retained-pcurve-evaluation.mjs'

/**
 * Builds two circular incidences on one support, optionally separated by a generated spline trim.
 * @param {'cone'|'cylinder'} surfaceType STEP surface on which the trims are projected.
 * @param {boolean} [includeSpline=false] Insert a curved cubic with no precomputed vertex parameters.
 * @returns {object[]} The two circular owner records sharing the same ordered wire.
 */
function createOwner(surfaceType, includeSpline = false) {
    const surface = surfaceType === 'cone' ? "CONICAL_SURFACE('',#4,2.,0.24)" : "CYLINDRICAL_SURFACE('',#4,2.)"
    const linked = StepEntityLinker.link(parseStep(`ISO-10303-21;HEADER;ENDSEC;DATA;
        #1=CARTESIAN_POINT('',(0.,0.,0.));#2=DIRECTION('',(0.,0.,1.));#3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3);#5=${surface};#6=CIRCLE('',#4,2.);
        #10=CARTESIAN_POINT('',(0.,2.,0.));#11=CARTESIAN_POINT('',(-0.9,2.,0.3));
        #12=CARTESIAN_POINT('',(-1.7,1.25,0.2));#13=CARTESIAN_POINT('',(-2.,0.,0.));
        #14=B_SPLINE_CURVE_WITH_KNOTS('',3,(#10,#11,#12,#13),.UNSPECIFIED.,.F.,.F.,(4,4),(0.,1.),.UNSPECIFIED.);
        ENDSEC;END-ISO-10303-21;`)).entities
    const edge = {
        id: 7,
        curve: linked.get(6),
        curveType: 'CIRCLE',
        start: [2, 0, 0],
        end: [0, 2, 0],
        curveMatchesEdgeOrientation: true,
        transferredParameterRange: [0, Math.PI / 2],
        workingParameterRange: [0, Math.PI / 2],
        workingParameterScale: 1
    }
    const next = { ...edge, id: 8, start: edge.end, end: edge.start, curveMatchesEdgeOrientation: false }
    const face = { id: 9, sameSense: true, surface: { entity: linked.get(5) }, bounds: [{ edges: [edge, next], sameSense: true }] }
    if (includeSpline) {
        next.start = [-2, 0, 0]
        next.curveMatchesEdgeOrientation = true
        next.transferredParameterRange = [Math.PI, 2 * Math.PI]
        next.workingParameterRange = next.transferredParameterRange.slice()
        face.bounds[0].edges.splice(1, 0, {
            id: 14, curve: linked.get(14), curveType: 'B_SPLINE_CURVE_WITH_KNOTS',
            start: [0, 2, 0], end: [-2, 0, 0], curveMatchesEdgeOrientation: true
        })
    }
    const owners = EdgePointAccess.buildEdgeOwnerSamplingInputs([face])
    return [owners.get(edge.id)[0], owners.get(next.id)[0]]
}

for (const type of ['cylinder', 'cone']) {
    test(`generated ${type} mesh pcurves follow changes to wire topology, precision and working units`, () => {
        StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
            const [owner, sibling] = createOwner(type)
            const edge = owner.edge
            const settings = { lengthUnitScale: 1, modelPrecision: 1e-7, repairPrecision: 1e-7 }
            const curve = AnalyticGeometry.describeCurve(edge.curve)
            const mesh = { lengthUnitScale: 1, linearDeflection: 0.01 }
            let previous
            /**
             * Compares a new splitter against an independent replay after a change to the wire or its projection context.
             * @returns {void} Updates the previous splitter for the next invalidation check.
             */
            function check() {
                const split = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, edge.id, settings)
                assert.equal(typeof split, 'function')
                assert.notStrictEqual(split, previous)
                assert.strictEqual(split, MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(sibling, edge.id, settings))
                const independent = StepMeshingScope.withoutPrivateStepMeshingInputs(() => MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, edge.id, settings))
                assert.notStrictEqual(independent, split)
                for (const [parameters, count] of [
                    [[0, Math.PI / 2], 2],
                    [[Math.PI, Math.PI / 2, 0.3, 0], 3],
                    [[-0, 0, 0.1, 0.1, Math.PI / 2], 5]
                ]) {
                    assert.deepEqual(split(parameters, curve, mesh, count), independent(parameters, curve, mesh, count))
                }
                previous = split
            }
            check()
            edge.transferredParameterRange[0] = -0
            check()
            edge.transferredParameterRange[1] *= 0.9
            check()
            edge.workingParameterRange[1] *= 0.9
            check()
            sibling.edge.end[1] = 1e-10
            check()
            owner.faceBoundSameSenses[0] = false
            check()
            owner.faceBoundEdges[0].reverse()
            check()
            settings.repairPrecision = 2e-7
            check()
            settings.modelPrecision = 3e-7
            check()
            settings.lengthUnitScale = 1 / 25.4
            check()
            edge.pcurveProjectionWorkingRange = [0, Math.PI / 2]
            edge.pcurveProjectionScale = 1
            check()
            edge.pcurveProjectionWorkingRange[0] = -0
            check()
            edge.pcurveProjectionWorkingRange[1] *= 0.9
            check()
            edge.pcurveProjectionScale = 0.5
            check()
            sibling.edge.pcurveProjectionWorkingRange = [0, Math.PI / 3]
            sibling.edge.pcurveProjectionScale = 1
            check()
            delete edge.pcurveProjectionWorkingRange
            check()
        }))
    })
}

test('raw ruled pcurve point evaluation retains the document values and preserves reference provenance on ordinary queries', () => {
    for (const last of [[0, 0.5], [0.33, 0.5]]) {
        const pcurve = StraightPcurve.buildOrderedPcurve([-0, -0], last, -0, 1, [1, 2])
        assert.equal(pcurve.type, last[0] === 0 ? 'line' : 'bspline_curve')
        for (const parameter of [-0, 0, 0.03125, 0.7, 1]) {
            const regular = ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter)
            const raw = ProjectedPcurveEvaluation.evaluateParameters(pcurve, parameter, false)
            assert.deepEqual(raw, regular)
            assert.ok(WorkingUv.read(regular, [1, 2]))
            assert.equal(WorkingUv.read(raw, [1, 2]), null)
        }
    }
})

test('segment diagnostic callbacks receive independent reference endpoint UVs on successive intervals', () => {
    const surface = { type: 'cylinder', radius: 2, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] }
    const pcurve = StraightPcurve.buildOrderedPcurve([0, 0], [0, 0.5], 0, 1, [1, 2])
    const evaluation = buildRetainedPcurveEvaluation(pcurve)
    const observations = []
    TangentialDeflection.splitCurveOnSurfaceParametersByDeflection2d([0, 0.5, 1], null, surface, { linearDeflection: 10 }, {
        evaluation,
        onSegmentEvaluation({ firstUv, lastUv }) {
            observations.push(WorkingUv.read(firstUv, [1, 2]))
            assert.ok(WorkingUv.read(lastUv, [1, 2]))
            lastUv[1] = 99
        }
    })
    assert.deepEqual(observations, [[0, 0], [0, 0.5]])
})

test('conical circle splitters reuse a mixed wire and follow its spline vertex parameters', () => {
    StepMeshingScope.withPrivateStepMeshingInputs(() => withMeshEvaluationScope(() => {
        const [owner, sibling] = createOwner('cone', true)
        const settings = { lengthUnitScale: 1, modelPrecision: 1e-7, stepEdgeParameterCache: new Map() }
        const circle = AnalyticGeometry.describeCurve(owner.edge.curve)
        const mesh = { lengthUnitScale: 1, linearDeflection: 0.01 }
        const first = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, owner.edge.id, settings)
        assert.equal(typeof first, 'function')
        const withWireCache = { ...settings, storedPcurveProjectionCache: new Map() }
        assert.strictEqual(MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(sibling, owner.edge.id, withWireCache), first)

        // STEP edge transfer can publish a more accurate parameter without replacing the edge or either vertex.
        const spline = owner.faceBoundEdges[0][1]
        assert.equal(spline.transferredParameterRange, undefined)
        const splineSplit = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, spline.id, settings)
        assert.equal(typeof splineSplit, 'function')
        const beforeEdit = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, owner.edge.id, settings)
        const key = settings.stepEdgeParameterCache.keys().next().value
        assert.ok(settings.stepEdgeParameterCache.has(key))
        settings.stepEdgeParameterCache.set(key, 0.25)
        const updated = MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, owner.edge.id, settings)
        assert.notStrictEqual(updated, beforeEdit)
        assert.strictEqual(MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(sibling, owner.edge.id, settings), updated)
        const fresh = StepMeshingScope.withoutPrivateStepMeshingInputs(() =>
            MeshingPcurveOwner.resolveMeshingOwnerPcurveSplitter(owner, owner.edge.id, settings)
        )
        for (const parameters of [[0, Math.PI / 2], [Math.PI / 2, 0.25, 0]]) {
            assert.deepEqual(updated(parameters, circle, mesh, parameters.length), fresh(parameters, circle, mesh, parameters.length))
        }
    }))
})
