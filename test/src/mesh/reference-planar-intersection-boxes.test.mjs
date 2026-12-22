import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { PlanarAnalyticPcurve } from '../../../src/brep/planar/geometry/analytic-pcurve.mjs'
import { WireIntersectionBounds } from '../../../src/brep/planar/healing/intersection-bounds.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from '../helpers/planar-wire-fixture.mjs'
import { REFERENCE_DIAGNOSTIC_MODULE } from '../../../tools/lib/reference-build.mjs'

const reference = createRequire(import.meta.url)(REFERENCE_DIAGNOSTIC_MODULE)({
    print() {},
    printErr() {}
})

test('trimmed circle and chord wire boxes match the working reference pcurves', async () => {
    const points = []
    const loops = []
    const edgeCurves = []
    for (const [x, y, radius, start, sweep, axis] of [[0.4, -0.8, 2.1, -0.74, 4.23, -0.31], [7.1, 1.3, 1.7, 2.43, 3.87, 0.83]]) {
        const index = points.length
        for (const angle of [start, start + sweep]) points.push([x + radius * Math.cos(angle), y + radius * Math.sin(angle), 0])
        loops.push([index, index + 1])
        edgeCurves[index] = { type: 'circle', center: [x, y, 0], radius, xAxis: [Math.cos(axis), Math.sin(axis), 0] }
    }
    const { bytes, faceId } = createPlanarWireFixture(points, loops, { edgeCurves, faceSameSense: false })
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(document)
    const { faces } = PlanarTopology.build(document, semantic.roots[0].representation, { fixPlanarIntersections: false })
    const curves = new Map(faces.flatMap((face) => face.bounds.flatMap((bound) =>
        bound.edges.map((edge) => [edge.id, AnalyticGeometry.describeCurve(edge.curve)])
    )))
    const surface = AnalyticGeometry.describeSurface(faces[0].surface.entity)
    for (const [linearUnit, lengthUnitScale] of [['millimeter', 1], ['inch', 1 / 25.4]]) {
        const trace = (await reference).TraceStepTopology(bytes, { faceIds: [faceId], traceClassification: true, linearUnit })
        assert.equal(trace.success, true)
        const boxes = trace.faces.flatMap((face) => face.wires).map((wire) => {
            const edges = wire.edges.map((edge) => ({
                range: [edge.pcurveFirstParameter, edge.pcurveLastParameter],
                pcurve: PlanarAnalyticPcurve.buildPlanarAnalyticPcurve(curves.get(edge.sourceId), surface, { lengthUnitScale })
            }))
            const box = WireIntersectionBounds.boundPlanarIntersectionWire(edges)
            const gap = 1e-7
            assert.deepEqual([box.min[0] - gap, box.min[1] - gap, box.max[0] + gap, box.max[1] + gap], wire.classification.bounds)
            return box
        })
        assert.equal(boxes.length, 2)
        assert.equal(WireIntersectionBounds.planarIntersectionBoxesDisjoint(...boxes), true)
    }
})

test('the intersection adaptor bounds the complete spline when one stored edge endpoint extrapolates', async () => {
    const knots = [0, 0.45, 1]
    const multiplicities = [4, 1, 4]
    const poles = [[0, 0], [1, 5], [3, -2], [4, 1], [6, 3]]
    for (const weights of [null, [1, 0.7, 2.1, 0.8, 1]]) {
        const descriptor = { degree: 3, knots, multiplicities, controlPoints: poles, domain: [0, 1], ...(weights ? { weights } : {}) }
        const pcurve = {
            type: 'bspline_curve', degree: 3, controlPoints: poles.map((point) => [...point, 0]),
            knotVector: knots.flatMap((knot, index) => Array(multiplicities[index]).fill(knot)), weights
        }
        for (const range of [[0.12, 0.81], [-0.04, 0.81], [0.3, 1.01], [0.13, 0.13]]) {
            const [lower, upper] = range[0] < 0 || range[1] > 1 ? descriptor.domain : range
            const expected = (await reference).TracePlanarCurveProjection({
                curve: descriptor, point: [0, 0], lower, upper, traceBounds: true, tolerance: 0
            })
            assert.equal(expected.success, true)
            assert.deepEqual(WireIntersectionBounds.boundPlanarIntersectionEdge({ pcurve, range }), expected.bounds)
        }
    }
})

test('2D box rejection compares the distance between unexpanded extrema with both working-unit gaps', () => {
    const at = (x) => ({ min: [x, 0], max: [x, 1] })
    assert.equal(WireIntersectionBounds.planarIntersectionBoxesDisjoint(at(0), at(2e-7)), false)
    // At this magnitude enlarging both coordinates first would round them to the same number.
    assert.equal(WireIntersectionBounds.planarIntersectionBoxesDisjoint(at(1e9), at(1e9 + 2 ** -22)), true)
    assert.equal(WireIntersectionBounds.planarIntersectionBoxesDisjoint(at(0), null), false)
})

test('large connected arc wires retain every occurrence without exhausting the argument stack', () => {
    const fixture = new URL('../helpers/subdivided-planar-arc-face.mjs', import.meta.url)
    const healer = new URL('../../../src/brep/planar/healing/analytic-wire-intersection-healing.mjs', import.meta.url)
    const script = `
        import assert from 'node:assert/strict'
        import { buildSubdividedPlanarArcFace } from ${JSON.stringify(fixture.href)}
        import { healPlanarAnalyticWireIntersections } from ${JSON.stringify(healer.href)}
        const face = buildSubdividedPlanarArcFace(24576)
        assert.deepEqual(face.bounds.map((bound) => bound.edges.length), [24576, 1])
        assert.equal(healPlanarAnalyticWireIntersections(face, { correctOrientation: false }), face)
    `
    execFileSync(process.execPath, ['--stack_size=128', '--input-type=module', '-e', script], { timeout: 60000 })
})
