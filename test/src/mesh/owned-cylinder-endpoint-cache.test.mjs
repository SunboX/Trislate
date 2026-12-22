import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { withMeshEvaluationScope } from '../../../src/mesh/mesh-evaluation-scope.mjs'

/**
 * Links an axial line and two cylindrical supports in a single STEP transfer.
 * @returns {Map<number, object>} Linked entities indexed by STEP record number.
 */
function entities() {
    const source = `ISO-10303-21; HEADER; ENDSEC; DATA;
        #1=CARTESIAN_POINT('',(1.,0.,0.)); #2=DIRECTION('',(0.,0.,1.)); #3=DIRECTION('',(1.,0.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,#2,#3); #5=VECTOR('',#2,1.); #6=LINE('',#1,#5);
        #7=CYLINDRICAL_SURFACE('',#4,2.); #8=CYLINDRICAL_SURFACE('',#4,3.); ENDSEC; END-ISO-10303-21;`
    return StepEntityLinker.link(parseStep(source)).entities
}

/**
 * Starts a working-space projection with two empty endpoint hints.
 * @returns {object} Independent transfer settings for one projector invocation.
 */
function settings() {
    return {
        workingCurveAlreadyTransferred: true,
        endpointProjectionSeeds: [null, null],
        lengthUnitScale: 1,
        modelPrecision: 1e-7,
        repairPrecision: 1e-7
    }
}

/**
 * Marks a generated straight pcurve so a cache hit can be identified by its generation.
 * @param {number} id Generation counter from the synthetic projector.
 * @returns {object} Document- and working-space line coefficients with four endpoint probes.
 */
function generatedPcurve(id) {
    return PcurveCache.markOwnedCylinderEndpointPcurve({
        id,
        type: 'line',
        origin: [0, 0, 0],
        direction: [1, 0, 0],
        workingUnitPcurve: { type: 'line', origin: [0, 0, 0], direction: [1, 0, 0] },
        endpointLineProjectionState: { probes: [[0, 0], [0, 0], [1, 1], [1, 1]] }
    })
}

test('owned cylinder endpoint pcurves key all projection inputs and isolate adaptor state', () => {
    const linked = entities()
    withMeshEvaluationScope(() => {
        const curve = AnalyticGeometry.describeCurve(linked.get(6))
        const surface = AnalyticGeometry.describeSurface(linked.get(7))
        const otherSurface = AnalyticGeometry.describeSurface(linked.get(8))
        let generated = 0
        const project = (support = surface, scale = 1, domain = [0, 1], options = settings()) =>
            PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, support, scale, domain, options, () => generatedPcurve(++generated))
        const first = project()
        const second = project()
        assert.equal(generated, 1)
        assert.notEqual(first, second)
        assert.notEqual(first.workingUnitPcurve, second.workingUnitPcurve)
        assert.notEqual(first.endpointLineProjectionState, second.endpointLineProjectionState)
        assert.equal(first.origin, second.origin)
        first.id = 99
        first.workingUnitPcurve.type = 'changed'
        assert.equal(project().id, 1)
        assert.equal(second.workingUnitPcurve.type, 'line')

        const variants = [
            () => project(otherSurface),
            () => project(surface, 2),
            () => project(surface, 1, [0, 2]),
            () => project(surface, 1, [-0, 1]),
            () => project(surface, 1, [0, 1], { ...settings(), lengthUnitScale: 2 }),
            () => project(surface, 1, [0, 1], { ...settings(), modelPrecision: 2e-7 }),
            () => project(surface, 1, [0, 1], { ...settings(), repairPrecision: 2e-7 }),
            () => project(surface, 1, [0, 1], { ...settings(), workingCurveDomain: [0, 2] }),
            () => project(surface, 1, [0, 1], { ...settings(), endpointProjectionSeeds: [[0, 0], null] }),
            () => project(surface, 1, [0, 1], { ...settings(), endpointProjectionSeeds: [[-0, 0], null] })
        ]
        for (const variant of variants) {
            const previous = generated
            variant()
            variant()
            assert.equal(generated, previous + 1)
        }
        for (const extra of [
            { surfaceProjectionResult: {} },
            { replaySharedEdgeReplacements: true },
            { workingCurveAlreadyTransferred: false },
            { onProgress: () => {} }
        ]) {
            const previous = generated
            const call = () => project(surface, 1, [0, 1], { ...settings(), ...extra })
            call()
            call()
            assert.equal(generated, previous + 2)
        }
    })
})

test('endpoint retention bypasses unknown producer results and recovers after exceptions', () => {
    const linked = entities()
    withMeshEvaluationScope(() => {
        const curve = AnalyticGeometry.describeCurve(linked.get(6))
        const surface = AnalyticGeometry.describeSurface(linked.get(7))
        let generated = 0
        for (const [foreignCurve, foreignSurface] of [[{ ...curve }, surface], [curve, { ...surface }]]) {
            const project = () =>
                PcurveCache.resolveOwnedCylinderEndpointPcurve(foreignCurve, foreignSurface, 1, [0, 1], settings(), () =>
                    generatedPcurve(++generated)
                )
            const previous = generated
            project()
            project()
            assert.equal(generated, previous + 2)
        }
        generated = 0
        const unmarked = () =>
            PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, [0, 1], settings(), () => ({
                id: ++generated,
                type: 'line',
                workingUnitPcurve: { type: 'line' },
                endpointLineProjectionState: { probes: [[0, 0], [0, 0], [1, 1], [1, 1]] }
            }))
        unmarked()
        unmarked()
        assert.equal(generated, 2)
        const unsupported = () =>
            PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, [0, 1], settings(), () =>
                PcurveCache.markOwnedCylinderEndpointPcurve({
                    id: ++generated,
                    type: 'circle',
                    workingUnitPcurve: { type: 'circle' },
                    endpointLineProjectionState: { probes: [[0, 0], [0, 0], [1, 1], [1, 1]] }
                })
            )
        unsupported()
        unsupported()
        assert.equal(generated, 4)
        assert.throws(
            () =>
                PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, [0, 1], settings(), () => {
                    throw new Error('projection failed')
                }),
            /projection failed/
        )
        const valid = () =>
            PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
        valid()
        valid()
        assert.equal(generated, 5)
    })
})

test('owned endpoint retention does not persist across mesh operations', () => {
    const linked = entities()
    let generated = 0
    for (let operation = 0; operation < 2; operation++) {
        withMeshEvaluationScope(() => {
            const curve = AnalyticGeometry.describeCurve(linked.get(6))
            const surface = AnalyticGeometry.describeSurface(linked.get(7))
            const project = () =>
                PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
            project()
            project()
        })
    }
    assert.equal(generated, 2)
})

test('owned endpoint retention bypasses active projection tracing', () => {
    const linked = entities()
    const key = 'DEBUG_CAD_TEST_ENDPOINT_PCURVE'
    const previousDebug = process.env[key]
    try {
        process.env[key] = '1'
        withMeshEvaluationScope(() => {
            const curve = AnalyticGeometry.describeCurve(linked.get(6))
            const surface = AnalyticGeometry.describeSurface(linked.get(7))
            let generated = 0
            const project = () =>
                PcurveCache.resolveOwnedCylinderEndpointPcurve(curve, surface, 1, [0, 1], settings(), () => generatedPcurve(++generated))
            project()
            project()
            assert.equal(generated, 2)
        })
    } finally {
        if (previousDebug === undefined) delete process.env[key]
        else process.env[key] = previousDebug
    }
})

test('seam projections distinguish source geometry, transferred geometry and ordered endpoint hints', () => {
    const linked = entities()
    withMeshEvaluationScope(() => {
        const curve = AnalyticGeometry.describeCurve(linked.get(6))
        const surface = AnalyticGeometry.describeSurface(linked.get(7))
        const policy = { sourceGeometry: true, tracing: false, hasCallback: false, hasPrivateEndpointCache: true }
        const inputs = settings()
        let calls = 0
        /**
         * Requests one projection in the chosen coordinate space using the current hints.
         * @param {object|null} policy Projection mode and ownership of the endpoint cache.
         * @returns {number} Generation of the retained or newly built cylindrical chord.
         */
        const project = (policy) => PcurveCache.resolveOwnedCylinderEndpointPcurve(
            curve, surface, 1, [0, 1], inputs, () => generatedPcurve(++calls), policy
        ).id

        // Both walks use the same descriptor and numeric interval. Only their coordinate spaces differ.
        assert.equal(project(null), 1)
        assert.equal(project(policy), 2)
        assert.equal(project(policy), 2)
        inputs.workingCurveAlreadyTransferred = false
        assert.equal(project(policy), 3)
        inputs.endpointProjectionCache = [{ point: [0, 0, 0], uv: [0, 1] }, { point: [0, 0, 0], uv: [1, 1] }]
        assert.equal(project(policy), 4)
        inputs.endpointProjectionCache.reverse()
        assert.equal(project(policy), 5)
        inputs.endpointProjectionCache.reverse()
        assert.equal(project(policy), 4)
        inputs.endpointProjectionCache[0].uv[0] = -0
        assert.equal(project(policy), 6)
    })
})
