import assert from 'node:assert/strict'
import test from 'node:test'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { GeneratedStepFaces } from '../helpers/generated-step-faces.mjs'
import { buildNaturalBsplineSurfaceFixture } from '../helpers/natural-bspline-surface-fixture.mjs'
import { buildBsplineExtrusionWireFixture } from '../helpers/bspline-extrusion-wire-fixture.mjs'
import { buildPeriodicNotchedExtrusionFixture } from '../helpers/periodic-notched-extrusion-fixture.mjs'
import { traceGeneratedMesh } from './generated-trim-geometry.mjs'

/**
 * Inserts cubic spans with full interior multiplicity into an untrimmed geometric set.
 * @param {number} spans Number of contiguous cubic patches.
 * @returns {Uint8Array} Natural support with four columns and shared C0 rows.
 */
function buildCompositeSurface(spans) {
    const source = new TextDecoder().decode(buildNaturalBsplineSurfaceFixture())
    const points = []
    const rows = []
    for (let i = 0; i <= 3 * spans; i++) {
        const ids = []
        for (let j = 0; j < 4; j++) {
            const id = 200 + points.length
            const z = i % 3 === 0 ? 0 : (j === 1 ? 1 : -0.5) * (1 + i / 20)
            points.push(`#${id}=CARTESIAN_POINT('',(${i},${j * 2},${z}));`)
            ids.push(`#${id}`)
        }
        rows.push(`(${ids})`)
    }
    const knots = Array.from({ length: spans + 1 }, (_, index) => index)
    const multiplicities = knots.map((knot) => knot === 0 || knot === spans ? 4 : 3)
    const support = `#11=B_SPLINE_SURFACE_WITH_KNOTS('',3,3,(${rows}),.UNSPECIFIED.,.F.,.F.,.F.,` +
        `(${multiplicities}),(4,4),(${knots}),(0.,1.),.UNSPECIFIED.);`
    return new TextEncoder().encode(source.replace(/#11=B_SPLINE_SURFACE_WITH_KNOTS[^;]+;/, support).replace('DATA;', 'DATA;\n' + points.join('\n')))
}

/**
 * Builds a short quarter-cylinder patch on a rational support extending above and below the trim.
 * @param {boolean} transposed Whether the linear support direction runs along U.
 * @param {number} height Distance between the two exposed circular rails.
 * @returns {Uint8Array} Ruled surface with both trimmed meridians and oppositely directed arcs.
 */
function buildRuledStrip(transposed, height) {
    const step = new GeneratedStepFaces()
    const rows = [-1, 1].map((z) => [[3, 0, z], [3, 3, z], [0, 3, z]].map((point) => step.point(point)))
    const grid = transposed ? rows : rows[0].map((point, index) => [point, rows[1][index]])
    const weight = Math.SQRT1_2
    const weights = transposed ? [[1, weight, 1], [1, weight, 1]] : [[1, 1], [weight, weight], [1, 1]]
    const [u, v] = transposed ? [1, 2] : [2, 1]
    const support = step.add(
        `(BOUNDED_SURFACE()B_SPLINE_SURFACE(${u},${v},(${grid.map((row) => `(${row})`)}),.UNSPECIFIED.,.F.,.F.,.F.)` +
        `B_SPLINE_SURFACE_WITH_KNOTS((${u + 1},${u + 1}),(${v + 1},${v + 1}),(0.,1.),(0.,1.),.UNSPECIFIED.)` +
        `GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_SURFACE((${weights.map((row) => `(${row})`)}))REPRESENTATION_ITEM('')SURFACE())`
    )
    const low = -height / 2
    const high = height / 2
    const a = [3, 0, low]
    const b = [0, 3, low]
    const c = [0, 3, high]
    const d = [3, 0, high]
    const wire = [
        step.arc([0, 0, low], 3, a, b), step.line(b, c),
        step.arc([0, 0, high], 3, c, d, { axis: [0, 0, -1] }), step.line(d, a)
    ]
    step.face(support, [transposed ? GeneratedStepFaces.reverse(wire) : wire])
    return step.bytes()
}

for (const linearUnit of ['millimeter', 'inch']) {
    for (const spans of [2, 4]) {
        test(`unbounded natural trims preserve all ${spans} C0 cubic spans in ${linearUnit}`, async () => {
            const { faces: [face], traced, result } = await traceGeneratedMesh(buildCompositeSurface(spans), { linearUnit })
            assert.equal(face.sourceKind, 'geometric_set_surface')
            assert.equal(face.bounds.length, 0)
            const surface = AnalyticGeometry.describeSurface(face.surface.entity)
            assert.equal(surface.controlPoints.length, 3 * spans + 1)
            assert.deepEqual(surface.uDomain, [0, spans])
            assert.equal(traced.edgePolygons.length, 4)
            assert.ok(traced.controlNodes.length > 100)
            assert.ok(traced.controlNodes.some((node) => node.iteration > 1))
            assert.equal(traced.triangles.length, result.meshes[0].index.array.length)
            for (let knot = 1; knot < spans; knot++) {
                assert.equal(surface.uKnotVector.filter((value) => value === knot).length, 3)
                assert.ok(traced.uvNodes.some(([u]) => u === knot))
            }
        })
    }

    for (const transposed of [false, true]) {
        for (const height of [0.12, 0.6]) {
            test(`rational strip keeps only its two circular boundary rows ${JSON.stringify({ transposed, height, linearUnit })}`, async () => {
                const { result, traced } = await traceGeneratedMesh(buildRuledStrip(transposed, height), { linearUnit })
                assert.equal(traced.edgePolygons.length, 4)
                assert.deepEqual(traced.controlNodes, [])
                assert.equal(traced.triangles.length, traced.frontierTriangles.length)
                const { attributes, index } = result.meshes[0]
                const scale = linearUnit === 'inch' ? 1 / 25.4 : 1
                const rows = [0, 0]
                for (let i = 0; i < attributes.position.array.length; i += 3) {
                    const [x, y, z] = attributes.position.array.slice(i, i + 3)
                    assert.ok(Math.abs(Math.hypot(x, y) - 3 * scale) < 1e-12)
                    assert.ok(Math.abs(Math.abs(z) - height / 2 * scale) < 1e-12)
                    rows[Number(z > 0)]++
                }
                assert.equal(rows[0], rows[1])
                assert.equal(index.array.length / 3, 2 * (rows[0] - 1))
            })
        }
    }

    for (const options of [{ degree: 2, cap: { returnSegments: 3 } }, { degree: 3, rational: true, faceSense: false }, { degree: 4, reverseLoop: true }]) {
        test(`spline extrusion retains both rails across control passes ${JSON.stringify({ linearUnit, options })}`, async () => {
            const { bytes, faceId } = buildBsplineExtrusionWireFixture(options)
            const { trace, topology } = await traceGeneratedMesh(bytes, { linearUnit })
            const face = trace.faces.find((item) => item.faceId === faceId)
            assert.equal(face.edgePolygons.length, 4)
            assert.equal(face.edgePolygons.filter((edge) => edge.nodes.length > 2).length, 2)
            assert.ok(face.controlNodes.length > 0)
            assert.equal(topology.faces.length, options.cap ? 2 : 1)
            assert.equal(face.points.length, face.uvNodes.length)
        })
    }

    for (const options of [{}, { curvedTrim: true }, { circle: true, axis: [1, 0, 0] }]) {
        test(`notched extrusion separates opposite seam occurrences ${JSON.stringify({ linearUnit, options })}`, async () => {
            const bytes = buildPeriodicNotchedExtrusionFixture(options)
            const { traced, topology } = await traceGeneratedMesh(bytes, { linearUnit })
            const edges = topology.faces[0].wires.flatMap((wire) => wire.edges)
            const seams = edges.filter((edge) => edge.sourceId === 0)
            assert.equal(seams.length, 2)
            assert.notEqual(seams[0].reversed, seams[1].reversed)
            assert.ok(traced.controlNodes.length > 0)
            assert.equal(edges.filter((edge) => edge.pcurveBspline?.degree === 3).length, options.curvedTrim ? 1 : 0)
            const polygons = traced.edgePolygons.filter((polygon) => polygon.edgeId === 0)
            assert.equal(polygons.length, 2)
            assert.deepEqual(polygons[0].parameters, polygons[1].parameters)
            assert.deepEqual(polygons[0].nodes.map((node) => traced.points[node]), polygons[1].nodes.map((node) => traced.points[node]))
        })
    }
}
