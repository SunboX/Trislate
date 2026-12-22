import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import test from 'node:test'
import { interpolateSharedParameterMap } from '../../../src/mesh/sampler/pcurves/parameter-alignment/parameter-map.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'
import { buildReparameterizedPlanarCurve } from '../helpers/reparameterized-planar-curve.mjs'

/**
 * Parses named diagnostic fields without rounding their numeric values.
 * @param {string} line A single pipe-delimited trace record.
 * @returns {Record<string, string>} Original literal for each field.
 */
function fields(line) {
    return Object.fromEntries(
        line
            .split('|')
            .slice(1)
            .map((field) => {
                const separator = field.indexOf('=')
                return [field.slice(0, separator), field.slice(separator + 1)]
            })
    )
}

test('scalar cubic maps retain projected knots and control points under nonlinear parameter changes', async (context) => {
    const logs = []
    /**
     * Records parameter alignment events for one projection.
     * @param {string} line Diagnostic output.
     * @returns {void}
     */
    function record(line) {
        if (line.startsWith('SAME_PARAMETER_')) {
            logs.push(line)
        }
    }
    const reference = await createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({ print: record, printErr: record })
    for (const [domain, middle] of [
        [[0, 1], 0.2],
        [[-2, 3], 0.7],
        [[2.3, 4.1], 0.35]
    ]) {
        await context.test(`domain ${domain}, interior parameter pole ${middle}`, () => {
            const { curve, pcurve } = buildReparameterizedPlanarCurve(
                middle,
                [
                    [0, 0],
                    [0.25, 1.1],
                    [1.75, -0.5]
                ],
                domain
            )
            logs.length = 0
            const result = reference.TracePlanarCurveProjection({
                curve: {
                    degree: pcurve.degree,
                    domain,
                    knots: domain,
                    multiplicities: [pcurve.degree + 1, pcurve.degree + 1],
                    controlPoints: pcurve.controlPoints.map((point) => point.slice(0, 2))
                },
                referenceCurve3d: {
                    degree: curve.degree,
                    domain,
                    knots: domain,
                    multiplicities: [curve.degree + 1, curve.degree + 1],
                    controlPoints: curve.controlPoints
                },
                support: { type: 'plane', origin: [0, 0, 0], xAxis: [1, 0, 0], zAxis: [0, 0, 1] },
                point: [0, 0, 0],
                lower: domain[0],
                upper: domain[1],
                precision: 1e-7,
                traceSameParameter: true
            })
            assert.equal(result.success, true)
            assert.equal(result.sameParameter, false)
            const distribution = logs.find((line) => line.startsWith('SAME_PARAMETER_DISTRIBUTION|stage=projected|'))
            const tangents = logs.find((line) => line.startsWith('SAME_PARAMETER_TANGENTS|'))
            const interpolation = logs.find((line) => line.startsWith('SAME_PARAMETER_INTERPOLATION|'))
            assert.ok(distribution && tangents && interpolation, 'The projection must require parameter correspondence repair')
            const samples = fields(distribution)
                .parameters.split(';')
                .map((pair) => {
                    const [parameter3d, parameter2d] = pair.split(',').map(Number)
                    return { parameter3d, parameter2d }
                })
            const actual = interpolateSharedParameterMap(samples, fields(tangents).values.split(',').map(Number))
            const expected = fields(interpolation)
            assert.ok(actual)
            assert.deepEqual(actual.knotVector, expected.knots.split(';').map(Number))
            assert.deepEqual(
                actual.controlPoints.map((point) => point[0]),
                expected.poles.split(';').map(Number)
            )
        })
    }
})
