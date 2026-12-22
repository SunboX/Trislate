import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a code-owned biquadratic surface with rectangular outer and hole trims.
 * @param {object} [options={}] Surface and trim variation.
 * @param {number} [options.height=1.7] Central support-pole height.
 * @param {number[][]} [options.holes] Rectangular inner trim bounds.
 * @param {boolean} [options.reversed=false] Whether the face is reversed.
 * @param {boolean} [options.rotate=false] Whether to cyclically permute the coordinates.
 * @param {boolean} [options.reverseCurves=false] Whether curve parameters oppose each topological edge.
 * @param {number[]} [options.translation=[2.3,-4.1,5.7]] Rigid coordinate translation.
 * @param {number[]} [options.outer=[0,0,1,1]] Rectangular outer trim bounds.
 * @param {number|null} [options.vInteriorKnot=null] Optional simple V knot inserted without changing the support shape.
 * @returns {Uint8Array} Geometry-only STEP fixture.
 */
export function buildMultiwireBsplineFixture({
    height = 1.7,
    holes = [
        [0.17, 0.22, 0.38, 0.64],
        [0.62, 0.31, 0.83, 0.79]
    ],
    reversed = false,
    rotate = false,
    reverseCurves = false,
    translation = [2.3, -4.1, 5.7],
    outer = [0, 0, 1, 1],
    vInteriorKnot = null
} = {}) {
    const rows = []
    let next = 1
    /** Emits an entity and returns its reference. */
    function add(body) {
        const ref = `#${next++}`
        rows.push(`${ref}=${body};`)
        return ref
    }
    /** Applies a rigid placement to the synthetic geometry. */
    function placed(point) {
        const rotated = rotate ? [point[2], point[0], point[1]] : point
        return rotated.map((value, axis) => value + translation[axis])
    }
    /** Emits a Cartesian point. */
    function point(values) {
        return add(`CARTESIAN_POINT('',(${placed(values).join(',')}))`)
    }
    /** Evaluates the biquadratic support in document coordinates. */
    function evaluate([u, v]) {
        return [12 * u, 8 * v, 4 * height * u * (1 - u) * v * (1 - v)]
    }
    // Insert one simple knot in the quadratic V basis without changing its shape.
    const vPoles = vInteriorKnot === null
        ? [[0, 0], [4, 1], [8, 0]]
        : [[0, 0], [4 * vInteriorKnot, vInteriorKnot], [4 + 4 * vInteriorKnot, 1 - vInteriorKnot], [8, 0]]
    const poles = [0, 1, 2].map((i) => vPoles.map(([y, weight]) => point([6 * i, y, i === 1 ? weight * height : 0])))
    const vMultiplicities = vInteriorKnot === null ? '(3,3)' : '(3,1,3)'
    const vKnots = vInteriorKnot === null ? '(0.,1.)' : `(0.,${vInteriorKnot},1.)`
    const surface = add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${poles.map((row) => `(${row.join(',')})`).join(',')}),` +
        `.UNSPECIFIED.,.F.,.F.,.F.,(3,3),${vMultiplicities},(0.,1.),${vKnots},.UNSPECIFIED.)`
    )
    /** Emits one exactly restricted quadratic trim loop. */
    function bound(uvs, outer) {
        const xyz = uvs.map(evaluate)
        const vertices = xyz.map((position) => add(`VERTEX_POINT('',${point(position)})`))
        const edges = uvs.map((uv, index) => {
            const end = uvs[(index + 1) % uvs.length]
            const midpoint = evaluate(uv.map((value, axis) => (value + end[axis]) * 0.5))
            const first = xyz[index]
            const last = xyz[(index + 1) % xyz.length]
            const control = midpoint.map((value, axis) => 2 * value - (first[axis] + last[axis]) * 0.5)
            const curvePoles = reverseCurves ? [last, control, first] : [first, control, last]
            const curve = add(
                `B_SPLINE_CURVE_WITH_KNOTS('',2,(${curvePoles.map(point).join(',')}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`
            )
            const edge = add(`EDGE_CURVE('',${vertices[index]},${vertices[(index + 1) % vertices.length]},${curve},${reverseCurves ? '.F.' : '.T.'})`)
            return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
        })
        const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
        return add(`${outer ? 'FACE_OUTER_BOUND' : 'FACE_BOUND'}('',${loop},.T.)`)
    }
    const bounds = [
        bound(
            [
                [outer[0], outer[1]],
                [outer[2], outer[1]],
                [outer[2], outer[3]],
                [outer[0], outer[3]]
            ],
            true
        )
    ]
    for (const [u0, v0, u1, v1] of holes)
        bounds.push(
            bound(
                [
                    [u0, v0],
                    [u0, v1],
                    [u1, v1],
                    [u1, v0]
                ],
                false
            )
        )
    const face = add(`ADVANCED_FACE('',(${bounds.join(',')}),${surface},.${reversed ? 'F' : 'T'}.)`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`, Number(face.slice(1)))
}
