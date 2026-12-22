import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { createPlanarWireFixture } from './planar-wire-fixture.mjs'

/** Subdivides one transferred circle into connected physical arcs on a planar face with a disjoint second circle. */
export function buildSubdividedPlanarArcFace(count) {
    const { bytes } = createPlanarWireFixture([[2, 0, 0], [8, 0, 0]], [[0], [1]], {
        edgeCurves: [{ type: 'circle', center: [0, 0, 0], radius: 2 }, { type: 'circle', center: [7, 0, 0], radius: 1 }]
    })
    const document = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const semantic = SemanticDocumentBuilder.build(document)
    const { faces } = PlanarTopology.build(document, semantic.roots[0].representation, { fixPlanarIntersections: false })
    const [first, second] = faces.flatMap((face) => face.bounds)
    const occurrence = first.edges[0]
    const circle = AnalyticGeometry.describeCurve(occurrence.curve)
    const vertices = Array.from({ length: count }, (_, index) => {
        const angle = (2 * Math.PI * index) / count
        return circle.origin.map((value, axis) =>
            value + circle.radius * (Math.cos(angle) * circle.xAxis[axis] + Math.sin(angle) * circle.yAxis[axis])
        )
    })
    const edges = vertices.map((start, index) => {
        const next = (index + 1) % count
        return {
            ...occurrence,
            id: 1000 + index,
            startVertexId: 1000 + index,
            endVertexId: 1000 + next,
            start,
            end: vertices[next],
            curveMatchesEdgeOrientation: true,
            transferredParameterRange: [(2 * Math.PI * index) / count, (2 * Math.PI * (index + 1)) / count]
        }
    })
    return { ...faces[0], bounds: [{ ...first, edges }, second] }
}
