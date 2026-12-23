import { BsplineRangeScale } from '../../../src/mesh/sampler/bspline/refinement/range-scale.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { compareReferenceResults } from '../../../tools/lib/reference-parity.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

/** Creates a rectangular trim on a code-owned polynomial B-spline support. */
function createThinSurfaceFixture(axis, workingLength, scale, degree) {
    const lengths = [1, 1]
    lengths[axis] = workingLength
    const controlPoints = Array.from({ length: degree + 1 }, (_, u) =>
        Array.from({ length: degree + 1 }, (_, v) => [(u * lengths[0]) / (degree * scale), (v * lengths[1]) / (degree * scale), 0])
    )
    const points = [controlPoints[0][0], controlPoints[degree][0], controlPoints[degree][degree], controlPoints[0][degree]]
    const fixture = createPlanarWireFixture(points, [[0, 1, 2, 3]])
    let source = new TextDecoder().decode(fixture.bytes)
    let nextId = Math.max(...Array.from(source.matchAll(/#(\d+)=/g), (match) => Number(match[1]))) + 1
    const records = []
    const poles = controlPoints.map((row) =>
        row.map((point) => {
            const id = nextId++
            records.push(`#${id}=CARTESIAN_POINT('',(${point.join(',')}));`)
            return `#${id}`
        })
    )
    source = source.replace(
        /#(\d+)=PLANE\([^;]+;/,
        (unused, id) =>
            `#${id}=B_SPLINE_SURFACE_WITH_KNOTS('',${degree},${degree},(${poles.map((row) => `(${row.join(',')})`).join(',')}),` +
            `.UNSPECIFIED.,.F.,.F.,.F.,(${degree + 1},${degree + 1}),(${degree + 1},${degree + 1}),(0.,1.),(0.,1.),.UNSPECIFIED.);`
    )
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    // STEP real exponents require a decimal mantissa and uppercase E.
    source = source.replace(
        /([\d.]+)e([+-]?\d+)/g,
        (unused, mantissa, exponent) => `${mantissa.includes('.') ? mantissa : `${mantissa}.`}E${exponent}`
    )
    return {
        bytes: new TextEncoder().encode(source),
        faceId: fixture.faceId,
        surface: {
            type: 'bspline_surface',
            uDegree: degree,
            vDegree: degree,
            uDomain: [0, 1],
            vDomain: [0, 1],
            uKnotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
            vKnotVector: [...Array(degree + 1).fill(0), ...Array(degree + 1).fill(1)],
            controlPoints
        }
    }
}

test('sub-resolution B-spline range axes use the reference tolerance gate in either direction and working unit', async () => {
    const require = createRequire(import.meta.url)
    const referenceBuild = await require(REFERENCE_DIAGNOSTIC_MODULE)({
        print() {},
        printErr() {}
    })
    const baseline = await require(REFERENCE_MODULE)({ print() {}, printErr() {} })
    for (const axis of [0, 1]) {
        for (const length of [9e-6, 1e-5, 1.1e-5]) {
            for (const degree of [1, 2]) {
                for (const [linearUnit, scale] of [
                    ['millimeter', 1],
                    ['inch', 1 / 25.4],
                    ['foot', 1 / 304.8]
                ]) {
                    const fixture = createThinSurfaceFixture(axis, length, scale, degree)
                    const parameters = { linearUnit }
                    const context = JSON.stringify({ axis, length, degree, linearUnit })
                    const reference = referenceBuild.ReadStepFileWithTrace(fixture.bytes, parameters, {
                        faceIds: [fixture.faceId],
                        traceOnly: true,
                        traceFullShape: true,
                        recordOriginalMeshingPass: true
                    })
                    assert.equal(reference.success, true, context)
                    const face = reference.trace.faces.find((entry) => entry.faceId === fixture.faceId)
                    assert.ok(face, context)
                    const range = BsplineRangeScale.buildSurfaceRangeScale(
                        fixture.surface,
                        [
                            [0, 0],
                            [1, 0],
                            [1, 1],
                            [0, 1]
                        ],
                        { lengthUnitScale: scale }
                    )
                    for (const direction of [0, 1]) {
                        const delta = direction === 0 ? range.gridStepU : range.gridStepV
                        const expected = face.rangeSplitterDelta[direction]
                        assert.ok(
                            Math.abs(delta - expected) <= 1e-12 * Math.max(1, Math.abs(expected)),
                            `${context}: ${delta} vs ${expected}`
                        )
                    }
                    const actual = await ReadStepFile(fixture.bytes, parameters)
                    const expected = baseline.ReadStepFile(fixture.bytes, parameters)
                    const comparison = compareReferenceResults(actual, expected)
                    assert.equal(comparison.equal, true, JSON.stringify({ context, comparison }))
                }
            }
        }
    }
})
