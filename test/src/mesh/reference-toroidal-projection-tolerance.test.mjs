import { CircularTorusPcurve } from '../../../src/mesh/sampler/torus/trimmed-faces/pcurves/circular-pcurve.mjs'
import { CylinderWirePcurveContext } from '../../../src/mesh/sampler/cylinder/wire-pcurve-context.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'

import { evaluateProjectionCurveEndpoints } from '../../../src/mesh/sampler/bspline/rails/projection-curve-endpoints.mjs'
import { projectToroidalEndpointProbes } from '../../../src/mesh/sampler/bspline/projected-pcurves/endpoints/toroidal-endpoint-probes.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

/** Returns the preceding or following positive binary64 distance, or the original value. */
function neighbor(value, offset) {
    const bits = new DataView(new ArrayBuffer(8))
    bits.setFloat64(0, value)
    bits.setBigUint64(0, bits.getBigUint64(0) + BigInt(offset))
    return bits.getFloat64(0)
}

/** Builds a meridian in a regular torus's parameter chart. A power-of-two radius preserves the working distance. */
function meridian(radius) {
    return {
        surface: {
            type: 'torus', origin: [128, 128, 0], xAxis: [1, 0, 0], yAxis: [0, 1, 0], zAxis: [0, 0, 1],
            majorRadius: 2 * radius, minorRadius: radius
        },
        curve: {
            type: 'circle', origin: [128, 128 + 2 * radius, 0], xAxis: [0, 1, 0], yAxis: [0, 0, 1], zAxis: [1, 0, 0], radius
        }
    }
}

test('toroidal chord projection checks the strict squared distance limit before periodic placement', async () => {
    let firstMode
    /** Reads the first probe decision after projecting the preceding arc. */
    function capture(line) {
        if (line.startsWith('AUDITED_ENDPOINT_GET_LINE|stage=result|') && line.includes('|point-index=0|')) {
            firstMode = line.includes('|mode=endpoint-cache|') ? 'cache' : 'value'
        }
    }
    const reference = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print: capture, printErr: capture
    })
    const seedDomain = [-0.4, 0]
    for (const radius of [1, 256]) {
        const { surface, curve } = meridian(radius)
        for (const modelPrecision of [1e-8, 1e-7, 2]) {
            const settings = { lengthUnitScale: 1, modelPrecision }
            const previous = CircularTorusPcurve.describe(surface, curve, ...seedDomain, settings)
            const endpoints = evaluateProjectionCurveEndpoints(curve, seedDomain, 1)
            const cache = CylinderWirePcurveContext.updateProjectionEndpointCache([], endpoints, previous.projectionEndpointUvs)
            for (const offset of [-1, 0, 1]) {
                const distance = neighbor(1e-7, offset)
                const first = Math.asin(distance / radius)
                const last = 0.4
                const domain = [first, last]
                const parameters = [first, 0.123, 0.257, last]
                firstMode = null
                const stock = reference.TraceAnalyticSurfaceParameters({
                    surface, curve: { ...curve, domain }, precision: modelPrecision, parameters, points: [[0, 0, 0]], seedDomain
                })
                const detail = JSON.stringify({ radius, modelPrecision, offset })
                assert.equal(stock.success, true, detail)
                assert.equal(firstMode, offset < 0 ? 'cache' : 'value', detail)
                const actualEndpoints = evaluateProjectionCurveEndpoints(curve, domain, 1)
                assert.equal(Math.hypot(...actualEndpoints.first.map((value, axis) => value - endpoints.last[axis])), distance, detail)
                const step = (last - first) / 22
                const options = { ...settings, endpointProjectionCache: cache }
                const probes = projectToroidalEndpointProbes(curve, surface, [first, first + step, first + 21 * step, last], options)
                assert.equal(probes.savedIndex === 0, firstMode === 'cache', detail)
                const pcurve = CircularTorusPcurve.describe(surface, curve, ...domain, options)
                assert.equal(pcurve.controlPoints ? 'bspline_curve' : 'line', stock.type, detail)
                assert.deepEqual(parameters.map((parameter) => CircularTorusPcurve.evaluate(pcurve, parameter)), stock.uvs, detail)
                if (stock.poles) {
                    assert.deepEqual(pcurve.controlPoints.map((point) => point.slice(0, 2)), stock.poles, detail)
                    assert.deepEqual(pcurve.knotVector, stock.knots.flatMap((knot, index) => Array(stock.multiplicities[index]).fill(knot)), detail)
                }
            }
        }
    }
})
