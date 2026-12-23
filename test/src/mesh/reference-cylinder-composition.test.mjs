import { CylinderCompositionGraph } from '../../../src/brep/cylinders/wire-composition.mjs'
import { StraightPcurve } from '../../../src/mesh/sampler/bspline/projected-pcurves/straight-pcurve.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { replaceCylindricalWirePaths } from '../helpers/cylindrical-wire-composition-fixture.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)
const quiet = { print() {}, printErr() {} }

/** Builds a contractible wire; STEP storage can be reversed while the physical region is preserved. */
function rectangle(first, last, lower, upper, reversed = false) {
    return {
        points: [
            [first, lower],
            [first, upper],
            [last, upper],
            [last, lower],
            [first, lower]
        ],
        reversed
    }
}

/**
 * Crosses the cutting meridian twice for each notch in the upper rail. Each return
 * across the seam bounds one additional physical patch on the cylindrical surface.
 */
function notchedUpperRail(count) {
    const points = [[0, 1], [0.3, 1]]
    for (let i = 0; i < count; i += 1) {
        const lower = 1 + (2 * i + 1) * 0.05
        const upper = 1 + (2 * i + 2) * 0.05
        points.push([0.3, lower], [-0.2, lower], [-0.2, upper], [0.3, upper])
    }
    points.push([0.7, 1 + 2 * count * 0.05], [0.7, 1], [2 * Math.PI, 1])
    return points
}

/** Compares the ordered physical edges actually dispatched to mesh jobs with the reference original shape and every retained pcurve sample. */
function comparePhysicalFaces(records, reference) {
    assert.equal(records.length, reference.length)
    const physical = new Map(),
        reversePhysical = new Map()
    for (const [i, { face, tolerances }] of records.entries()) {
        const expect = reference[i]
        assert.equal(face.bounds.length, expect.wires.length)
        for (const [j, wire] of face.bounds.entries()) {
            const expected = expect.wires[j].edges
            assert.equal(wire.edges.length, expected.length)
            for (const [k, edge] of wire.edges.entries()) {
                const referenceBuild = expected[k]
                assert.equal(edge.sourceEdgeId ?? edge.id, referenceBuild.sourceId)
                assert.equal(edge.sameSense, !referenceBuild.reversed)
                assert.deepStrictEqual(
                    edge.storedWorkingVertices.points.map((entry) => entry[1]),
                    referenceBuild.vertices
                )
                assert.deepStrictEqual(edge.workingParameterRange, [referenceBuild.firstParameter, referenceBuild.lastParameter])
                if (physical.has(edge.id)) assert.equal(physical.get(edge.id), referenceBuild.edgeIndex)
                if (reversePhysical.has(referenceBuild.edgeIndex)) assert.equal(reversePhysical.get(referenceBuild.edgeIndex), edge.id)
                physical.set(edge.id, referenceBuild.edgeIndex)
                reversePhysical.set(referenceBuild.edgeIndex, edge.id)
                const { pcurve, scale } = edge.composedCylinderPcurve
                const tolerance = Math.max(edge.healedEdgeTolerance ?? 0, tolerances.get(edge.id) ?? 0)
                assert.equal(tolerance, referenceBuild.tolerance / scale)
                for (const { parameter, uv } of referenceBuild.pcurveSamples) {
                    const point =
                        pcurve.type === 'line'
                            ? StraightPcurve.evaluateSurfaceCurve(pcurve, parameter)
                            : BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, edge.workingParameterRange)
                    assert.deepStrictEqual(point.slice(0, 2), uv)
                }
            }
        }
    }
}

test('a cut cylinder publishes its physical roots, nested or disjoint holes, and meridian children in reference order', async () => {
    const [stock, diagnostic] = await Promise.all([
        require(path.resolve(REFERENCE_MODULE))({ ...quiet }),
        require(REFERENCE_DIAGNOSTIC_MODULE)({ ...quiet })
    ])
    const base = buildSeparateCircularCylinderFixture({ firstAngle: 0.23, secondAngle: 0, faceSameSense: true, forwardRailOccurrences: true })
    const faceId = 12
    const disjoint = [rectangle(3.95, 4.13, 0.19, 0.37), rectangle(4.5, 4.73, 0.61, 0.78, true)]
    const data = [
        { holes: disjoint, units: ['centimeter'] },
        { holes: disjoint, boundOrder: [3, 1, 2, 0], units: ['centimeter'] },
        { holes: [rectangle(4.05, 4.65, 0.18, 0.81), rectangle(4.25, 4.4, 0.43, 0.56, true)], units: ['centimeter'] },
        { holes: [rectangle(-0.13, 0.13, 0.44, 0.55)], units: ['inch'] },
        { upperPath: notchedUpperRail(1), units: ['millimeter', 'centimeter', 'foot'] },
        { upperPath: notchedUpperRail(2), holes: disjoint, units: ['inch'] },
        { upperPath: notchedUpperRail(3), units: ['centimeter'] },
        {
            upperPath: [
                [0, 1],
                [1.1, 1],
                [0.8, 1],
                [3.1, 1],
                [2 * Math.PI, 1]
            ],
            units: ['millimeter', 'inch']
        }
    ]
    const counts = new Set()
    for (const { units, ...geometry } of data) {
        const bytes = replaceCylindricalWirePaths(base, geometry)
        for (const linearUnit of units) {
            const params = { linearUnit }
            const expected = stock.ReadStepFile(bytes, params)
            assert.ok(expected.success)
            const reference = diagnostic.TraceStepTopology(bytes, { ...params, faceIds: [faceId] })
            const records = []
            const actual = await ReadStepFile(bytes, params, {
                parallelMesh: {
                    async runMeshJobs(jobs, run) {
                        const copies = structuredClone(jobs)
                        for (const job of copies)
                            for (const face of job.faces)
                                if (face.id === faceId) records.push({ face, tolerances: job.options.meshingSettings.edgeToleranceById })
                        return Promise.all(copies.map(run))
                    }
                }
            })
            assert.deepStrictEqual(actual, expected)
            assert.deepStrictEqual(await ReadStepFile(bytes, params), expected)
            comparePhysicalFaces(records, reference.faces)
            counts.add(records.length)
        }
    }
    assert.ok(counts.has(1) && counts.has(2) && counts.has(3) && counts.has(4))
})

test('a dispatched cylindrical hole retains its reference working pcurves when it crosses the natural angular origin', async () => {
    const referenceBuild = await require(path.resolve(REFERENCE_MODULE))({ ...quiet })
    for (const { firstAngle, secondAngle, rotated, holes } of [
        { firstAngle: 2.4, secondAngle: 2.4, holes: [{ startAngle: 5.9, endAngle: 6.9 }] },
        { firstAngle: 2.1, secondAngle: 2.4, rotated: true, holes: [{ startAngle: 6.01, endAngle: 6.97 }] }
    ]) {
        const bytes = buildSeparateCircularCylinderFixture({ firstAngle, secondAngle, faceSameSense: true, rotated, holes })
        const params = { linearDeflectionType: 'absolute_value', linearDeflection: 0.07, angularDeflection: 0.61 }
        assert.deepStrictEqual(await ReadStepFile(bytes, params), referenceBuild.ReadStepFile(bytes, params))
    }
})

test('cylindrical curve checks preserve squared distance at the floating-point tolerance boundary', () => {
    const point = [1, 2 ** -26, 0]
    assert.equal(Math.sqrt(1 + 2 ** -52), 1)
    assert.equal(CylinderCompositionGraph.curveWithinTolerance(point, [0, 0, 0], 1), false)
    assert.equal(CylinderCompositionGraph.curveWithinTolerance([1, 0, 0], [0, 0, 0], 1), true)
})
