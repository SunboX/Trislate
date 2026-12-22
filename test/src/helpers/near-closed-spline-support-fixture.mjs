import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a trimmed cubic support whose seam gap crosses reference closure tolerance under unit conversion.
 * @param {{gap?: number, transpose?: boolean, endSpread?: number, trimRange?: number[], lowerV?: number}} [options={}] Lower seam gap,
 * axis transposition, additional upper gap, cubic trim interval and lower linear trim parameter.
 * @returns {Uint8Array} Code-owned STEP face with exact polynomial boundary curves.
 */
export function buildNearClosedSplineSupportFixture({ gap = 1e-5, transpose = false, endSpread = 0, trimRange = [0.12, 0.86], lowerV = 0.18 } = {}) {
    const rows = []
    let next = 1
    /**
     * Appends an anonymous STEP entity to the current fixture.
     * @param {string} body Entity constructor expression.
     * @returns {string} STEP reference to the appended entity.
     */
    function add(body) {
        const reference = `#${next++}`
        rows.push(`${reference}=${body};`)
        return reference
    }
    /**
     * Appends a model-space Cartesian point.
     * @param {number[]} value Coordinates of the new point.
     * @returns {string} STEP point reference.
     */
    const point = (value) => add(`CARTESIAN_POINT('',(${value.join(',')}))`)
    const controls = [
        [0, 0, 0],
        [3, 2, 0],
        [-2, 3, 0],
        [gap, 0, 0]
    ]
    const poles = controls.map((pole, index) => [pole, [pole[0] + (index === controls.length - 1 ? endSpread : 0), pole[1], 2]])
    const net = transpose ? poles[0].map((unused, v) => poles.map((row) => row[v])) : poles
    const degrees = transpose ? [1, 3] : [3, 1]
    const surface = add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',${degrees.join(',')},(${net.map((row) => `(${row.map(point).join(',')})`).join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(${degrees[0] + 1},${degrees[0] + 1}),(${degrees[1] + 1},${degrees[1] + 1}),(0.,1.),(0.,1.),.UNSPECIFIED.)`
    )
    /**
     * Evaluates the cubic section of the support or its U derivative.
     * @param {number} u Cubic parameter.
     * @param {number} v Linear parameter.
     * @param {boolean} [derivative=false] Whether the trim tangent is requested.
     * @returns {number[]} Model-space section point or tangent.
     */
    function value(u, v, derivative = false) {
        const basis = derivative
            ? [-3 * (1 - u) ** 2, 3 * (1 - u) * (1 - 3 * u), 3 * u * (2 - 3 * u), 3 * u * u]
            : [(1 - u) ** 3, 3 * u * (1 - u) ** 2, 3 * u * u * (1 - u), u ** 3]
        return [0, 1, 2].map(
            (axis) => controls.reduce((sum, pole, index) => sum + pole[axis] * basis[index], 0) +
                (axis === 0 ? endSpread * v * basis[3] : 0) + (axis === 2 && !derivative ? 2 * v : 0)
        )
    }
    const uvs = [
        [trimRange[0], lowerV],
        [trimRange[1], lowerV],
        [trimRange[1], 0.82],
        [trimRange[0], 0.82]
    ]
    const positions = uvs.map(([u, v]) => value(u, v))
    const vertices = positions.map((position) => add(`VERTEX_POINT('',${point(position)})`))
    const edges = uvs.map(([u, v], index) => {
        const last = (index + 1) % uvs.length
        const [otherU] = uvs[last]
        const first = positions[index]
        const end = positions[last]
        const span = otherU - u
        const degree = span === 0 ? 1 : 3
        const curvePoles =
            degree === 1
                ? [first, end]
                : [
                      first,
                      first.map((coordinate, axis) => coordinate + (span * value(u, v, true)[axis]) / 3),
                      end.map((coordinate, axis) => coordinate - (span * value(otherU, v, true)[axis]) / 3),
                      end
                  ]
        const curve = add(
            `B_SPLINE_CURVE_WITH_KNOTS('',${degree},(${curvePoles.map(point).join(',')}),.UNSPECIFIED.,.F.,.F.,(${degree + 1},${degree + 1}),(0.,1.),.UNSPECIFIED.)`
        )
        const edge = add(`EDGE_CURVE('',${vertices[index]},${vertices[last]},${curve},.T.)`)
        return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    })
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.T.)`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`, Number(face.slice(1)))
}
