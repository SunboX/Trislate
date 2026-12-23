import { geometryKind } from '../helpers/diagnostic-output.mjs'
import { BsplineCurve } from '../../../src/brep/surfaces/bspline/curves/curve-and-descriptors.mjs'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { ReadStepFile } from '../../../src/api/step-importer.mjs'
import { buildSeparateCircularCylinderFixture } from '../helpers/separate-circular-cylinder-fixture.mjs'
import { REFERENCE_MODULE, REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const require = createRequire(import.meta.url)

test('periodic spline rail children retain their own basis period, placed pcurve and post-shell tolerances', async () => {
    const options = { print() {}, printErr() {} }
    const [reader, diagnostic] = await Promise.all([
        require(path.resolve(REFERENCE_MODULE))({ ...options }),
        require(REFERENCE_DIAGNOSTIC_MODULE)({ ...options })
    ])
    const controls = [
        { knotOrigin: 0, lowerStart: -0.23, crossesBasisEnd: true },
        { knotOrigin: 10, lowerStart: -0.23, crossesBasisEnd: true },
        { knotOrigin: 10, lowerStart: 1.22, crossesBasisEnd: false },
        { knotOrigin: 3.5, lowerStart: -0.41, crossesBasisEnd: true, rebuilt: true, radius: 1.6, height: 4.1, rotated: true, scale: 1.7 },
        { knotOrigin: -7.25, lowerStart: -0.11, crossesBasisEnd: true, rebuilt: true, radius: 3.2, height: 2.8, rotated: true, scale: 0.72 },
        {
            knotOrigin: -7.25, lowerStart: -0.11, crossesBasisEnd: true, rebuilt: true, radius: 3.2, height: 2.8,
            rotated: true, scale: 0.72, unit: 'millimeter'
        }
    ]
    for (const { knotOrigin, lowerStart, crossesBasisEnd, rebuilt, radius = 2.1, height = 3.9, rotated = false, scale = 1, unit } of controls) {
        const parameters = {
            linearUnit: unit ?? (rotated ? 'centimeter' : 'millimeter'),
            linearDeflectionType: 'absolute_value',
            linearDeflection: rotated ? 0.0032 : 0.028,
            angularDeflection: rotated ? 0.92 : 0.87
        }
        const bytes = buildSeparateCircularCylinderFixture({
            radius,
            height,
            scale,
            rotated,
            firstAngle: lowerStart,
            secondAngle: 0,
            faceSameSense: true,
            forwardRailOccurrences: true,
            secondRailSpline: true,
            secondRailSplineKnotOrigin: knotOrigin,
            secondRailSplineVertexKnot: 1
        })
        const expected = reader.ReadStepFile(bytes, parameters)
        assert.equal(expected.success, true)
        assert.deepStrictEqual(await ReadStepFile(bytes, parameters), expected)
        const reference = diagnostic.TraceStepTopology(bytes, { ...parameters, faceIds: [12], traceSurfaceGeometry: true })
        assert.equal(reference.faces.length, 1)
        let observed = false
        const actual = await ReadStepFile(bytes, parameters, {
            parallelMesh: {
                /** Verifies the same physical and topological records that cross the worker boundary. */
                async runMeshJobs(jobs, run) {
                    const cloned = structuredClone(jobs)
                    assert.equal(cloned.length, 1)
                    const { faces, options } = cloned[0]
                    const wire = reference.faces[0].wires[0]
                    const edges = faces[0].bounds[0].edges
                    assert.equal(edges.length, wire.edges.length)
                    let sawWrappedChild = false
                    let sawRebuiltPcurve = false
                    for (const [ordinal, ref] of wire.edges.entries()) {
                        if (ref.sourceId === 0 || geometryKind(ref.curveType) !== 'BSplineCurve') continue
                        const edge = edges[ordinal]
                        assert.equal(edge.sourceEdgeId, ref.sourceId)
                        assert.deepStrictEqual(edge.workingParameterRange, [ref.firstParameter, ref.lastParameter])
                        const tol = Math.max(
                            edge.healedEdgeTolerance ?? 0,
                            options.meshingSettings.edgeToleranceById.get(edge.id) ?? 0
                        )
                        const stored = edge.composedCylinderPcurve
                        const pcurve = stored.pcurve.workingUnitPcurve ?? stored.pcurve
                        assert.equal(tol, ref.tolerance / stored.scale)
                        assert.equal(pcurve.degree, ref.pcurveBspline.degree)
                        assert.deepStrictEqual(
                            pcurve.controlPoints.map(([u, v]) => [u, v]),
                            ref.pcurveBspline.controlPoints
                        )
                        assert.deepStrictEqual(
                            pcurve.knotVector,
                            ref.pcurveBspline.knots.flatMap((knot, index) => Array(ref.pcurveBspline.multiplicities[index]).fill(knot))
                        )
                        for (const { parameter, uv } of ref.pcurveSamples) {
                            const evaluated = BsplineCurve.evaluateAdaptorPoint(pcurve, parameter, edge.workingParameterRange)
                            assert.deepStrictEqual(evaluated.slice(0, 2), uv)
                        }
                        sawRebuiltPcurve ||= pcurve.degree > 3
                        sawWrappedChild ||= ref.firstParameter < knotOrigin + 1
                        observed = true
                    }
                    assert.equal(sawWrappedChild, crossesBasisEnd)
                    if (rebuilt) assert.equal(sawRebuiltPcurve, true)
                    return Promise.all(cloned.map(run))
                }
            }
        })
        assert.equal(observed, true)
        assert.deepStrictEqual(actual, expected)
    }
})
