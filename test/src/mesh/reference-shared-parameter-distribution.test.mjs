import { ParameterCorrespondence } from '../../../src/mesh/sampler/pcurves/parameter-alignment/correspondence-distribution.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import {
    interpolateSharedParameterMap,
    evaluateSharedParameterMap
} from '../../../src/mesh/sampler/pcurves/parameter-alignment/parameter-map.mjs'
import { approximateSharedParameterCurve } from '../../../src/mesh/sampler/pcurves/parameter-alignment/adaptive-approximation.mjs'
import { buildReparameterizedPlanarCurve } from '../helpers/reparameterized-planar-curve.mjs'
import {
    checkSharedParameterMap,
    increaseParameterCorrespondences
} from '../../../src/mesh/sampler/pcurves/parameter-alignment/map-validation.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Reads named reference diagnostic fields while preserving their original floating-point values. */
function fields(line) {
    return Object.fromEntries(
        line
            .split('|')
            .slice(1)
            .map((entry) => {
                const index = entry.indexOf('=')
                return [entry.slice(0, index), entry.slice(index + 1)]
            })
    )
}

test('independently parameterized curve adaptors match reference samples after parameter alignment', async (context) => {
    const logs = []
    /** Records the selected repair's own data, without storing unrelated reference diagnostics. */
    const record = (line) => {
        if (line.startsWith('SAME_PARAMETER_')) logs.push(line)
    }
    const referenceBuild = await createRequire(import.meta.url)(
        REFERENCE_DIAGNOSTIC_MODULE
    )({
        print: record,
        printErr: record
    })
    for (const variant of [
        { domain: [0, 1], middle: 0.125, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] },
        { domain: [2.3, 6.4], middle: 0.3, origin: [7.1, -3.2, 1.4], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0] },
        { domain: [-3.7, -1.2], middle: 0.45, origin: [-2.8, 4.1, 9.3], xAxis: [0, 0, 1], yAxis: [1, 0, 0], zAxis: [0, 1, 0] },
        { domain: [0, 1], middle: 0.125, curved: true, origin: [0, 0, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1] },
        { domain: [-1.3, 2.7], middle: 0.3, curved: true, origin: [4, 2, -1], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0] }
    ]) {
        await context.test(JSON.stringify(variant), () => {
            const { domain, origin, xAxis, yAxis, zAxis } = variant
            let curve = {
                type: 'bspline_curve',
                degree: 1,
                domain,
                knotVector: [domain[0], domain[0], domain[1], domain[1]],
                weights: null,
                controlPoints: [origin.slice(), origin.map((value, i) => value + xAxis[i])]
            }
            let pcurve = {
                type: 'bspline_curve',
                degree: 2,
                domain,
                knotVector: [...Array(3).fill(domain[0]), ...Array(3).fill(domain[1])],
                controlPoints: [
                    [0, 0, 0],
                    [variant.middle, 0, 0],
                    [1, 0, 0]
                ],
                weights: null
            }
            if (variant.curved) {
                const pair = buildReparameterizedPlanarCurve(variant.middle, [[0, 0], [0.3, 0.7], [1, -0.2]], domain)
                curve = { ...pair.curve, controlPoints: pair.curve.controlPoints.map((point) =>
                    origin.map((value, i) => point[0] * xAxis[i] + point[1] * yAxis[i] + value)
                ) }
                pcurve = pair.pcurve
            }
            logs.length = 0
            const expected = referenceBuild.TracePlanarCurveProjection({
                curve: {
                    degree: pcurve.degree,
                    domain,
                    knots: domain,
                    multiplicities: [pcurve.degree + 1, pcurve.degree + 1],
                    controlPoints: pcurve.controlPoints.map((point) => point.slice(0, 2))
                },
                referenceCurve3d: {
                    degree: curve.degree, domain, knots: domain,
                    multiplicities: [curve.degree + 1, curve.degree + 1], controlPoints: curve.controlPoints
                },
                point: origin,
                support: { type: 'plane', origin, xAxis, zAxis },
                lower: domain[0],
                upper: domain[1],
                precision: 1e-7,
                traceSameParameter: true
            })
            assert.equal(expected.success, true)
            assert.equal(expected.sameParameter, false)
            const reference = fields(logs.find((line) => line.startsWith('SAME_PARAMETER_DISTRIBUTION|stage=projected|')))
            /** Evaluates the retained pcurve through the reference plane adaptor's linear form. */
            const evaluateOnSurface = (parameter) => {
                const uv = ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, parameter)
                return origin.map((value, i) => uv[0] * xAxis[i] + uv[1] * yAxis[i] + value)
            }
            const actual = ParameterCorrespondence.collectCorrespondences(curve, domain, evaluateOnSurface, 1e-7)
            assert.ok(actual)
            assert.deepEqual(
                actual.samples.map(({ parameter3d, parameter2d }) => [parameter3d, parameter2d]),
                reference.parameters.split(';').map((entry) => entry.split(',').map(Number))
            )
            assert.equal(actual.sharedParameter, expected.sameParameter)
            const tangents = fields(logs.find((line) => line.startsWith('SAME_PARAMETER_TANGENTS|')))
                .values.split(',')
                .map(Number)
            const actualTangents = ParameterCorrespondence.computeTangents(curve, (parameter) => {
                const derivative = BsplineCurve.evaluateDerivatives(pcurve, parameter, 1, {
                    clampParameter: false,
                    adaptorBounds: domain
                })[1]
                return xAxis.map((value, i) => derivative[0] * value + derivative[1] * yAxis[i])
            })
            assert.deepEqual(actualTangents, tangents)
            const stages = logs.filter((line) => line.startsWith('SAME_PARAMETER_INTERPOLATION|')).map(fields)
            let samples = actual.samples
            let bestSquaredTolerance = 1e-7 * 1e-7
            let previousTolerance = 2e100
            for (const stage of stages) {
                const map = interpolateSharedParameterMap(samples, actualTangents)
                assert.deepEqual(
                    map.controlPoints.map((point) => point[0]),
                    stage.poles.split(';').map(Number)
                )
                assert.deepEqual(map.knotVector, stage.knots.split(';').map(Number))
                const checked = checkSharedParameterMap(
                    curve,
                    domain,
                    evaluateOnSurface,
                    samples,
                    map,
                    Math.sqrt(bestSquaredTolerance),
                    previousTolerance
                )
                assert.equal(checked.accepted, stage.accepted === '1')
                assert.equal(checked.tolerance, Number(stage.tolerance))
                previousTolerance = checked.tolerance
                if (checked.accepted) {
                    const settings = fields(logs.find((line) => line.startsWith('SAME_PARAMETER_APPROXIMATION|')))
                    /** Combines the parameter map with the retained pcurve to evaluate position and tangent. */
                    const evaluateComposed = (parameter, derivative) => {
                        const values = evaluateSharedParameterMap(map, parameter, derivative)
                        if (!derivative) return ParameterCorrespondence.evaluateAdaptorCurvePoint(pcurve, values[0]).slice(0, 2)
                        return BsplineCurve.evaluateDerivatives(pcurve, values[0], 1, { clampParameter: false, adaptorBounds: domain })[1]
                            .slice(0, 2)
                            .map((value) => value * values[1])
                    }
                    const approximation = approximateSharedParameterCurve(
                        domain,
                        evaluateComposed,
                        settings.resolutions.split(',').map(Number),
                        Number(settings.maximumDegree),
                        Number(settings.maximumSegments)
                    )
                    assert.ok(approximation)
                    assert.equal(approximation.degree, expected.degree)
                    assert.deepEqual(approximation.controlPoints, expected.controlPoints)
                    assert.deepEqual(approximation.knots, expected.knots)
                    assert.deepEqual(approximation.multiplicities, expected.multiplicities)
                    break
                }
                const increased = increaseParameterCorrespondences(
                    curve,
                    evaluateOnSurface,
                    samples,
                    map,
                    1e-7,
                    bestSquaredTolerance
                )
                assert.equal(increased.changed, true)
                samples = increased.samples
                bestSquaredTolerance = increased.bestSquaredTolerance
            }
        })
    }
})
