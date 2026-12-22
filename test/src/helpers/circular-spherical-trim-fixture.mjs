import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/** Builds a code-owned spherical trim with separate circular arcs in an oblique parameter frame. */
export function buildCircularSphericalTrimFixture({
    radius = 3.7,
    axis = [-0.7, 0.3, -0.2],
    splineArcs = false,
    splitArc = false,
    sameSense = true,
    firstAngle = 0,
    lengthUnit = 'millimeter',
    permutation = [0, 1, 2],
    translation = [13.1, -7.3, 5.9]
} = {}) {
    const rows = []
    /** Appends one STEP entity and returns its reference. */
    function add(body) {
        rows.push(`#${rows.length + 1}=${body};`)
        return `#${rows.length}`
    }
    /** Encodes a geometric point or direction triple. */
    function coordinates(type, values) {
        return add(`${type}('',(${values.join(',')}))`)
    }
    const origin = coordinates('CARTESIAN_POINT', [0, 0, 0])
    /** Encodes a circle or sphere axis placement at the common center. */
    function frame(normal, xAxis) {
        return add(`AXIS2_PLACEMENT_3D('',${origin},${coordinates('DIRECTION', normal)},${coordinates('DIRECTION', xAxis)})`)
    }
    const circleFrames = [frame([0, 0, 1], [1, 0, 0]), frame([1, 0, 0], [0, 1, 0]), frame([0, 1, 0], [0, 0, 1])]
    const circles = circleFrames.map((placement, index) => {
        if (!splineArcs) return add(`CIRCLE('',${placement},${radius})`)
        const controls = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1], [1, 0]]
        const poles = controls.map(([x, y]) => coordinates('CARTESIAN_POINT',
            (index === 0 ? [x, y, 0] : index === 1 ? [0, x, y] : [y, 0, x]).map((value) => value * radius)))
        const weights = controls.map((unused, pole) => pole % 2 === 0 ? 1 : Math.SQRT1_2)
        return add(`(BOUNDED_CURVE()B_SPLINE_CURVE(2,(${poles.join(',')}),.UNSPECIFIED.,.T.,.F.)B_SPLINE_CURVE_WITH_KNOTS((3,2,2,2,3),(0.,1.,2.,3.,4.),.UNSPECIFIED.)CURVE()GEOMETRIC_REPRESENTATION_ITEM()RATIONAL_B_SPLINE_CURVE((${weights.join(',')}))REPRESENTATION_ITEM(''))`)
    })
    const points = [[radius * Math.cos(firstAngle), radius * Math.sin(firstAngle), 0], [0, radius, 0], [0, 0, radius]]
    if (splitArc) points.splice(1, 0, [radius * Math.SQRT1_2, radius * Math.SQRT1_2, 0])
    const vertices = points.map((point) => add(`VERTEX_POINT('',${coordinates('CARTESIAN_POINT', point)})`))
    const edgeReferences = vertices.map((vertex, index) => {
        const circleIndex = splitArc ? Math.max(0, index - 1) : index
        const edge = add(`EDGE_CURVE('',${vertex},${vertices[(index + 1) % vertices.length]},${circles[circleIndex]},.T.)`)
        return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    })
    const wire = add(`EDGE_LOOP('',(${edgeReferences.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${wire},.T.)`)
    const sphere = add(`SPHERICAL_SURFACE('',${frame(axis, [1, 0, 0])},${radius})`)
    const face = add(`ADVANCED_FACE('',(${bound}),${sphere},.${sameSense ? 'T' : 'F'}.)`)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, Number(face.slice(1)), { permutation, translation }, { lengthUnit })
}
