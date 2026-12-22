import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { StepGeometryScope } from '../../../src/brep/surfaces/analytic/descriptors/step-geometry-descriptor-scope.mjs'
import { StepMeshingScope } from '../../../src/brep/transfer/private-step-meshing-scope.mjs'
import { PcurveCache } from '../../../src/mesh/sampler/bspline/projected-pcurves/cache/pcurve.mjs'
import { CylinderEndpointPcurve } from '../../../src/mesh/sampler/cylinder/generated-endpoint-pcurve.mjs'
import { WorkingUv } from '../../../src/mesh/sampler/geometry/working-uv.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'

const SURFACE = {
    type: 'cylinder',
    radius: 1,
    origin: [0, 0, 0],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    zAxis: [0, 0, 1]
}

/**
 * Converts a linked quadratic B-spline inside the ownership and cache scopes used by STEP transfer.
 * @param {(curve: object) => void} operation Synchronous checks on the newly converted curve.
 * @returns {void}
 */
function withLinkedCurve(operation) {
    const text = `ISO-10303-21;HEADER;ENDSEC;DATA;
    #1=CARTESIAN_POINT('',(1.25,0.,-1.));#2=CARTESIAN_POINT('',(1.,0.5,3.));#3=CARTESIAN_POINT('',(0.,1.5,-0.25));
    #4=B_SPLINE_CURVE_WITH_KNOTS('',2,(#1,#2,#3),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.);
    ENDSEC;END-ISO-10303-21;`
    const entity = StepEntityLinker.link(parseStep(text)).entities.get(4)
    StepGeometryScope.withScope(() =>
        StepMeshingScope.withPrivateStepMeshingInputs(() =>
            PcurveCache.withScope(() => {
                const curve = AnalyticGeometry.describeCurve(entity)
                assert.ok(StepMeshingScope.getUnobservedGeometryState(curve))
                operation(curve)
            })
        )
    )
}

/**
 * Runs line fitting for a rejected chord and returns the capture record together with the projection.
 * @param {object} curve Converted 3D curve.
 * @param {number[]} domain Working trim to project.
 * @param {number} scale Working length units per document unit.
 * @param {object} captured Destination record, optionally requesting borrowed samples.
 * @param {object|null} [trace=null] Optional probe destination, which disables sample retention.
 * @returns {{captured: object, projection: object}} Filled capture and endpoint projection.
 */
function capture(curve, domain, scale, captured, trace = null) {
    const projection = CylinderEndpointPcurve.preparePcurve(
        curve,
        SURFACE,
        [0, 1],
        { workingCurveDomain: domain, lengthUnitScale: scale },
        captured,
        trace
    )
    assert.equal(projection?.pcurve, null)
    return { captured, projection }
}

/**
 * Reduces an endpoint projection to comparable numbers, including each endpoint's working provenance.
 * @param {object} projection Projection data for a rejected straight chord.
 * @param {number} scale Working length units per document unit.
 * @returns {object} Plain values of the projection.
 */
function projectionValues(projection, scale) {
    return {
        endpoints: projection.endpoints.map((uv) => [uv.slice(), WorkingUv.read(uv, [1, scale])]),
        endpointSeeds: projection.endpointSeeds,
        recompute: projection.recompute
    }
}

test('read-only captures borrow the retained lattice with the same values as independent copies', () => {
    withLinkedCurve((curve) => {
        for (const [domain, scale] of [
            [[0, 1], 1],
            [[0.125, 0.875], 1],
            [[0.125, 0.875], 25.4],
            [[-0, 1], 1],
            [[0.6, 0.95], 1]
        ]) {
            const copied = capture(curve, domain, scale, {})
            const borrowed = capture(curve, domain, scale, { readOnlySamples: true })
            const borrowedAgain = capture(curve, domain, scale, {
                readOnlySamples: true
            })
            const copiedAgain = capture(curve, domain, scale, {})

            assert.deepStrictEqual(borrowed.captured.samples, copied.captured.samples)
            for (const field of ['curve', 'scale', 'alreadyTransferred', 'first', 'last', 'step']) {
                assert.ok(Object.is(borrowed.captured[field], copied.captured[field]), field)
            }
            assert.deepStrictEqual(projectionValues(borrowed.projection, scale), projectionValues(copied.projection, scale))

            // Borrowers share one retained lattice. Copying callers keep receiving independent points.
            assert.equal(borrowedAgain.captured.samples, borrowed.captured.samples)
            assert.notEqual(copied.captured.samples, borrowed.captured.samples)
            assert.notEqual(copiedAgain.captured.samples, copied.captured.samples)
            assert.notEqual(copiedAgain.captured.samples[0].point, borrowed.captured.samples[0].point)
            assert.deepStrictEqual(copiedAgain.captured.samples, copied.captured.samples)

            const count = borrowed.captured.samples.length
            for (const record of [borrowed.captured, copied.captured]) {
                assert.equal(
                    CylinderEndpointPcurve.readPreparedCylinderSamples(record, curve, scale, count, domain[0], domain[1], false),
                    record.samples
                )
            }

            // Editing an independent copy never reaches the lattice that later borrowers read.
            const expected = structuredClone(borrowed.captured.samples)
            copied.captured.samples[1].parameter = -7
            copied.captured.samples[2].point[0] += 55
            copied.captured.samples.pop()
            assert.deepStrictEqual(capture(curve, domain, scale, { readOnlySamples: true }).captured.samples, expected)
            assert.deepStrictEqual(capture(curve, domain, scale, {}).captured.samples, expected)
        }
    })
})

test('only an exact true flag borrows, and unretained samples are shared by every capture form', () => {
    withLinkedCurve((curve) => {
        const domain = [0.125, 0.875]
        const borrowed = capture(curve, domain, 1, { readOnlySamples: true }).captured.samples
        for (const flag of [undefined, false, null, 0, 1, 'true', {}]) {
            const samples = capture(curve, domain, 1, { readOnlySamples: flag }).captured.samples
            assert.notEqual(samples, borrowed)
            assert.deepStrictEqual(samples, borrowed)
        }
        // Tracing bypasses retention: the fresh lattice belongs to this one call for either form.
        const traced = capture(curve, domain, 1, { readOnlySamples: true }, {}).captured.samples
        assert.notEqual(traced, borrowed)
        assert.deepStrictEqual(traced, borrowed)
        assert.deepStrictEqual(capture(curve, domain, 1, {}, {}).captured.samples, borrowed)
        // A different trim replaces the retained interval without touching the lattice a borrower still holds.
        const snapshot = structuredClone(borrowed)
        const other = capture(curve, [0.25, 0.75], 1, { readOnlySamples: true }).captured.samples
        assert.notEqual(other, borrowed)
        assert.deepStrictEqual(borrowed, snapshot)
        assert.deepStrictEqual(capture(curve, domain, 1, { readOnlySamples: true }).captured.samples, snapshot)
    })
})

test('an accepted chord fills neither capture form and yields the same line', () => {
    withLinkedCurve((curve) => {
        const settings = {
            workingCurveDomain: [0.5, 0.5 + 1e-6],
            lengthUnitScale: 1
        }
        const copied = {}
        const borrowed = { readOnlySamples: true }
        const expected = CylinderEndpointPcurve.preparePcurve(curve, SURFACE, [0, 1], settings, copied)
        const actual = CylinderEndpointPcurve.preparePcurve(curve, SURFACE, [0, 1], settings, borrowed)
        assert.ok(expected.pcurve)
        assert.deepStrictEqual(actual.pcurve, expected.pcurve)
        assert.deepStrictEqual(copied, {})
        assert.deepStrictEqual(borrowed, { readOnlySamples: true })
    })
})

test('descriptors without private operation state hand their fresh samples to both capture forms', () => {
    const curve = {
        type: 'bspline_curve',
        degree: 2,
        controlPoints: [
            [1.25, 0, -1],
            [1, 0.5, 3],
            [0, 1.5, -0.25]
        ],
        knotVector: [0, 0, 0, 1, 1, 1],
        domain: [0, 1]
    }
    const copied = outcomeOf(() => capture(curve, [0, 1], 1, {}).captured.samples)
    const borrowed = outcomeOf(() => capture(curve, [0, 1], 1, { readOnlySamples: true }).captured.samples)
    assert.deepStrictEqual(borrowed, copied)
})

/**
 * Captures a value or the thrown message, so both capture forms must also agree on failures.
 * @param {() => unknown} operation Synchronous projection.
 * @returns {{value: unknown}|{error: string}} Comparable outcome.
 */
function outcomeOf(operation) {
    try {
        return { value: operation() }
    } catch (error) {
        return { error: String(error?.message ?? error) }
    }
}
