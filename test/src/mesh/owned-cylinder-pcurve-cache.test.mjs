import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'

/** Creates generic STEP curve and surface owners in the same transfer. */
function entities() {
    const source = `ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(1.,0.,0.)); #2=CARTESIAN_POINT('',(0.,1.,0.)); #3=CARTESIAN_POINT('',(-1.,0.,1.));
        #4=DIRECTION('',(0.,0.,1.)); #5=DIRECTION('',(1.,0.,0.)); #6=AXIS2_PLACEMENT_3D('',#1,#4,#5);
        #7=B_SPLINE_CURVE_WITH_KNOTS('',2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
        #8=CYLINDRICAL_SURFACE('',#6,2.); #9=CYLINDRICAL_SURFACE('',#6,2.); ENDSEC; END-ISO-10303-21;`
    return StepEntityLinker.link(parseStep(source)).entities
}

/** Enters the same read-only geometry and pcurve scope as a mesh evaluation. */
function exercise(operation) {
    const linked = entities()
    return withMeshEvaluationScope(() =>
        operation(AnalyticGeometry.describeCurve(linked.get(7)), AnalyticGeometry.describeSurface(linked.get(8)), AnalyticGeometry.describeSurface(linked.get(9)))
    )
}

/** Creates the private shape produced by the interpolator while collecting is active. */
function generatedPcurve(id) {
    const working = {
        type: 'bspline_curve',
        degree: 2,
        weights: null,
        controlPoints: [[0, 0, 0], [1, 1, 0], [2, 0, 0]],
        knotVector: [0, 0, 0, 1, 1, 1],
        domain: [0, 1]
    }
    return PcurveCache.markOwnedGeneratedCylinderPcurve({
        ...working,
        controlPoints: working.controlPoints.map((point) => point.slice()),
        workingUnitPcurve: working,
        parameterScaleFactor: [1, 1],
        id
    })
}

/** Supplies a normal transferred-curve projection with no endpoint continuation. */
function settings() {
    return {
        workingCurveAlreadyTransferred: true,
        endpointProjectionSeeds: [null, null],
        lengthUnitScale: 1,
        modelPrecision: 1e-7,
        repairPrecision: 1e-7
    }
}

test('owned cylinder pcurves retain private coefficients and separate adaptor state', () => {
    let generated = 0
    exercise((curve, surface, otherSurface) => {
        const project = (support = surface, scale = 1, domain = [0, 1], options = settings()) =>
            PcurveCache.resolveOwnedCylinderPcurve(curve, support, scale, domain, options, () => generatedPcurve(++generated))
        const first = project()
        const second = project()
        assert.equal(generated, 1)
        assert.notEqual(first, second)
        assert.notEqual(first.workingUnitPcurve, second.workingUnitPcurve)
        assert.equal(first.controlPoints, second.controlPoints)
        assert.equal(first.workingUnitPcurve.controlPoints, second.workingUnitPcurve.controlPoints)
        first.id = 999
        first.workingUnitPcurve.degree = 7
        assert.equal(second.id, 1)
        assert.equal(second.workingUnitPcurve.degree, 2)
        assert.equal(project().id, 1)

        const variants = [
            () => project(otherSurface),
            () => project(surface, 2),
            () => project(surface, 1, [0, 2]),
            () => project(surface, 1, [0, 1], { ...settings(), modelPrecision: 2e-7 }),
            () => project(surface, 1, [0, 1], { ...settings(), repairPrecision: 2e-7 }),
            () => project(surface, 1, [0, 1], { ...settings(), workingModelPrecision: 3e-7 }),
            () => project(surface, 1, [0, 1], { ...settings(), lengthUnitScale: 2 }),
            () => project(surface, 1, [0, 1], { ...settings(), reverseProjectionWalk: true }),
            () => project(surface, 1, [-0, 1]),
            () => project(surface, 1, [0, 1], { ...settings(), endpointProjectionSeeds: [[0, 0], null] }),
            () => project(surface, 1, [0, 1], { ...settings(), endpointProjectionSeeds: [[-0, 0], null] })
        ]
        for (const variant of variants) {
            const previous = generated
            variant()
            assert.equal(generated, previous + 1)
            variant()
            assert.equal(generated, previous + 1)
        }
    })
    exercise((curve, surface) =>
        PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
    )
    assert.equal(generated, 13)
})

test('owned cylinder retention bypasses stateful, foreign and unexpected projection results', () => {
    exercise((curve, surface) => {
        let generated = 0
        for (const extra of [
            { replaySharedEdgeReplacements: true },
            { surfaceProjectionResult: {} },
            { endpointProjectionCache: {} },
            { onProgress: () => {} },
            { workingCurveDomain: [0, 1] },
            { workingCurveAlreadyTransferred: false }
        ]) {
            const options = { ...settings(), ...extra }
            const project = () => PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], options, () => generatedPcurve(++generated))
            const previous = generated
            project()
            project()
            assert.equal(generated, previous + 2)
        }
        for (const [foreignCurve, foreignSurface] of [[{ ...curve }, surface], [curve, { ...surface }]]) {
            const project = () =>
                PcurveCache.resolveOwnedCylinderPcurve(foreignCurve, foreignSurface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
            const previous = generated
            project()
            project()
            assert.equal(generated, previous + 2)
        }
        const debugKey = 'DEBUG_CAD_TEST_OWNED_PCURVE'
        const previousDebug = process.env[debugKey]
        try {
            process.env[debugKey] = '1'
            const project = () =>
                PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
            const previous = generated
            project()
            project()
            assert.equal(generated, previous + 2)
        } finally {
            if (previousDebug === undefined) delete process.env[debugKey]
            else process.env[debugKey] = previousDebug
        }
        const unmarked = () => PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], settings(), () => ({ id: ++generated }))
        let previous = generated
        unmarked()
        unmarked()
        assert.equal(generated, previous + 2)
        const unsupported = () =>
            PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], settings(), () =>
                PcurveCache.markOwnedGeneratedCylinderPcurve({ type: 'line', id: ++generated })
            )
        previous = generated
        unsupported()
        unsupported()
        assert.equal(generated, previous + 2)
        assert.throws(
            () =>
                PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], settings(), () => {
                    throw new Error('projection failed')
                }),
            /projection failed/
        )
        previous = generated
        const valid = () => PcurveCache.resolveOwnedCylinderPcurve(curve, surface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
        valid()
        valid()
        assert.equal(generated, previous + 1)
    })
})
