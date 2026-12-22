import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { CurveGeometry } from '../../../src/brep/surfaces/analytic/vector-utils.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { sampleAnalyticConeEdgeSamples } from '../../../src/mesh/sampler/cone/analytic-cone-edge-samples.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Suppresses optional reference projector diagnostics. */
function silence() {}

const referencePath = REFERENCE_DIAGNOSTIC_MODULE
const referenceBuild = createRequire(import.meta.url)(referencePath)({ print: silence, printErr: silence })
const surface = {
    type: 'cone',
    origin: [0, 0, 0],
    xAxis: [1, 0, 0],
    yAxis: [0, 1, 0],
    zAxis: [0, 0, 1],
    radius: 3,
    semiAngle: Math.PI / 4
}

/** Builds a plane section of the cone which crosses its natural U seam at parameter zero. */
function section(name) {
    const parabolic = name === 'PARABOLA'
    const offset = 2
    const origin = parabolic ? [offset / 2, 0, offset / 2 - surface.radius] : [offset, 0, -surface.radius]
    const xAxis = parabolic ? [-1, 0, 1] : [0, 0, 1]
    const zAxis = parabolic ? [-1, 0, -1] : [-1, 0, 0]
    /** Creates a linked STEP coordinate or direction. */
    const vector = (name, value) => ({ name, linkedArgs: ['', value] })
    const placement = {
        name: 'AXIS2_PLACEMENT_3D',
        linkedArgs: ['', vector('CARTESIAN_POINT', origin), vector('DIRECTION', zAxis), vector('DIRECTION', xAxis)]
    }
    const entity = { name, linkedArgs: ['', placement, ...(parabolic ? [offset / (2 * Math.SQRT2)] : [offset, offset])] }
    return { entity, curve: AnalyticGeometry.describeCurve(entity), xAxis, zAxis }
}

for (const name of ['HYPERBOLA', 'PARABOLA']) {
    test(`adjacent ${name} intervals on a cone retain the reference continuous periodic branch`, async () => {
        const reference = await referenceBuild
        const { entity, curve, xAxis, zAxis } = section(name)
        for (const scale of [1, 0.1, 1 / 304.8]) {
            const parameters = [-0.08, 0.07, 0.18]
            const working = parameters.map((value) => (name === 'PARABOLA' ? value * scale : value))
            const settings = {
                lengthUnitScale: scale,
                modelPrecision: 0.08,
                linearDeflection: 0.001,
                angularDeflection: 0.25,
                minimumCurveLength: 0.0001,
                storedPcurveProjectionCache: [],
                storedPcurveProjectionSurface: surface
            }
            for (let index = 0; index < 2; index += 1) {
                const domain = parameters.slice(index, index + 2)
                const positions = domain.map((parameter) => CurveGeometry.evaluatePoint(curve, parameter))
                const reversed = index > 0
                if (reversed) positions.reverse()
                const edge = {
                    curve: entity,
                    start: positions[0],
                    end: positions[1],
                    transferredParameterRange: domain,
                    workingParameterRange: working.slice(index, index + 2),
                    workingParameterScale: scale,
                    curveMatchesEdgeOrientation: !reversed
                }
                const samples = sampleAnalyticConeEdgeSamples(edge, curve, surface, positions, settings)
                const last = samples[reversed ? 0 : samples.length - 1]
                assert.equal(last.parameter, working[index + 1])
                // The reference interval starts on the far side of the seam. Both accepted
                // chords have the same terminal projection as the continuous interval.
                const expected = reference.TraceNonperiodicConicProjection({
                    curve: {
                        ...curve,
                        xAxis,
                        zAxis,
                        origin: curve.origin.map((value) => value * scale),
                        ...(name === 'PARABOLA'
                            ? { focalLength: curve.focalLength * scale }
                            : { majorRadius: curve.majorRadius * scale, minorRadius: curve.minorRadius * scale })
                    },
                    point: [0, 0, 0],
                    cone: { ...surface, radius: surface.radius * scale },
                    parameters: [working[0], working[index + 1]],
                    precision: settings.modelPrecision * scale
                })
                assert.equal(expected.success, true)
                const endpoint = expected.projectedUvs.at(-1)
                assert.ok(endpoint[0] > 2 * Math.PI)
                assert.deepEqual(last.pcurve.workingUnitPcurve.controlPoints.at(-1).slice(0, 2), endpoint)
                assert.deepEqual(settings.storedPcurveProjectionCache[0].uv, endpoint)
            }
        }
    })
}
