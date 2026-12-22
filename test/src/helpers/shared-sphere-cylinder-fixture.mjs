import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a spherical patch with circular edges shared by cylindrical patches.
 * @param {{radius?:number, firstAngle?:number, splitArc?:boolean, lengthPrecision?:number, placement?:object}} [options={}] Patch dimensions, subdivision, STEP uncertainty and placement.
 * @returns {Uint8Array} Synthetic STEP model.
 */
export function buildSharedSphereCylinderFixture({
    radius = 2.7,
    firstAngle = 0,
    splitArc = false,
    lengthPrecision,
    placement = { permutation: [0, 1, 2], translation: [13.1, -7.3, 5.9] }
} = {}) {
    const rows = []
    /** Appends a STEP entity and returns its reference. */
    function add(body) {
        rows.push(`#${rows.length + 1}=${body};`)
        return `#${rows.length}`
    }
    /** Encodes a point or direction. */
    function coordinates(type, values) {
        return add(`${type}('',(${values.join(',')}))`)
    }
    const origin = coordinates('CARTESIAN_POINT', [0, 0, 0])
    /** Encodes an axis placement at the center. */
    function frame(normal, xAxis) {
        return add(`AXIS2_PLACEMENT_3D('',${origin},${coordinates('DIRECTION', normal)},${coordinates('DIRECTION', xAxis)})`)
    }
    const axes = [[0, 0, 1], [1, 0, 0], [-Math.sin(firstAngle), Math.cos(firstAngle), 0]]
    const xAxes = [[1, 0, 0], [0, 1, 0], [0, 0, 1]]
    const frames = axes.map((axis, index) => frame(axis, xAxes[index]))
    const circles = frames.map((placement) => add(`CIRCLE('',${placement},${radius})`))
    const points = [[radius * Math.cos(firstAngle), radius * Math.sin(firstAngle), 0], [0, radius, 0], [0, 0, radius]]
    if (splitArc) points.splice(1, 0, [radius * Math.SQRT1_2, radius * Math.SQRT1_2, 0])
    const vertices = points.map((point) => add(`VERTEX_POINT('',${coordinates('CARTESIAN_POINT', point)})`))
    const edges = vertices.map((vertex, index) => {
        const circleIndex = splitArc ? Math.max(0, index - 1) : index
        return add(`EDGE_CURVE('',${vertex},${vertices[(index + 1) % vertices.length]},${circles[circleIndex]},.T.)`)
    })
    const edgeReferences = edges.map((edge) => add(`ORIENTED_EDGE('',*,*,${edge},.T.)`))
    const wire = add(`EDGE_LOOP('',(${edgeReferences.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${wire},.T.)`)
    const sphere = add(`SPHERICAL_SURFACE('',${frame([-0.7, 0.3, -0.2], [1, 0, 0])},${radius})`)
    const faceIds = [Number(add(`ADVANCED_FACE('',(${bound}),${sphere},.T.)`).slice(1))]
    const height = radius * 0.8
    for (let index = 0; index < edges.length; index += 1) {
        const circleIndex = splitArc ? Math.max(0, index - 1) : index
        const direction = axes[circleIndex]
        const next = (index + 1) % edges.length
        const upperPoints = [points[index], points[next]].map((point) => point.map((value, axis) => value + direction[axis] * height))
        const upperVertices = upperPoints.map((point) => add(`VERTEX_POINT('',${coordinates('CARTESIAN_POINT', point)})`))
        const upperOrigin = coordinates('CARTESIAN_POINT', direction.map((value) => value * height))
        const upperFrame = add(
            `AXIS2_PLACEMENT_3D('',${upperOrigin},${coordinates('DIRECTION', direction)},${coordinates('DIRECTION', xAxes[circleIndex])})`
        )
        const upperCircle = add(`CIRCLE('',${upperFrame},${radius})`)
        const upperEdge = add(`EDGE_CURVE('',${upperVertices[0]},${upperVertices[1]},${upperCircle},.T.)`)
        /** Creates a straight axial boundary edge. */
        function axialEdge(startPoint, startVertex, endVertex, sign) {
            const linePoint = coordinates('CARTESIAN_POINT', startPoint)
            const vector = add(`VECTOR('',${coordinates('DIRECTION', direction.map((value) => value * sign))},1.)`)
            return add(`EDGE_CURVE('',${startVertex},${endVertex},${add(`LINE('',${linePoint},${vector})`)},.T.)`)
        }
        const endLine = axialEdge(points[next], vertices[next], upperVertices[1], 1)
        const startLine = axialEdge(upperPoints[0], upperVertices[0], vertices[index], -1)
        const ring = [
            add(`ORIENTED_EDGE('',*,*,${edges[index]},.T.)`),
            add(`ORIENTED_EDGE('',*,*,${endLine},.T.)`),
            add(`ORIENTED_EDGE('',*,*,${upperEdge},.F.)`),
            add(`ORIENTED_EDGE('',*,*,${startLine},.T.)`)
        ]
        const cylinderWire = add(`EDGE_LOOP('',(${ring.join(',')}))`)
        const cylinderBound = add(`FACE_OUTER_BOUND('',${cylinderWire},.T.)`)
        const cylinder = add(`CYLINDRICAL_SURFACE('',${frames[circleIndex]},${radius})`)
        faceIds.push(Number(add(`ADVANCED_FACE('',(${cylinderBound}),${cylinder},.F.)`).slice(1)))
    }
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, faceIds, placement, { lengthUnit: 'millimeter', lengthPrecision })
}
