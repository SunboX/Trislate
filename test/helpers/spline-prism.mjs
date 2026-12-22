import { BoxDocument } from './box.mjs'

/**
 * Builds a closed shell whose planar caps and ruled spline sides share the same curved trim edges.
 * The lower plane has a reversed face sense, while both cap wires follow the outward normal.
 * @param {number} [bow=0.25] Outward displacement of the middle control point on each side.
 * @param {boolean} [extended=false] Extend the supporting curves beyond both topological vertices.
 * @returns {Uint8Array} B-rep with two planar faces, four quadratic spline surfaces and twelve shared edges.
 */
export function buildSplinePrism(bow = 0.25, extended = false) {
    const doc = new BoxDocument()
    const corners = [
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3]
    ]
    const poles = [
        [2, -bow],
        [4 + bow, 1.5],
        [2, 3 + bow],
        [-bow, 1.5]
    ]
    const caps = [0, 2].map((z) => {
        const points = corners.map(([x, y]) => doc.point([x, y, z]))
        const vertices = points.map((point) => doc.add(`VERTEX_POINT('',${point})`))
        const rails = poles.map(([x, y], i) => {
            const next = (i + 1) % 4
            const controls = [points[i], doc.point([x, y, z]), points[next]]
            // The input poles run against the topological edge. Both owners must retain the repaired interval.
            const basis = extended
                ? [
                      [1.75, 1.75],
                      [1.75, -0.25],
                      [-0.25, -0.25]
                  ].map(([u, v]) => {
                      const start = corners[i],
                          end = corners[next],
                          mid = poles[i]
                      // Blossom of the quadratic Bézier evaluated on an extended parameter interval.
                      const point = start.map(
                          (value, axis) => value * (1 - u) * (1 - v) + mid[axis] * (u + v - 2 * u * v) + end[axis] * u * v
                      )
                      return doc.point([...point, z])
                  })
                : controls.toReversed()
            const curve = doc.add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${basis.join(',')}),.UNSPECIFIED.,.F.,.F.,(3,3),(2.,5.),.UNSPECIFIED.)`)
            const edge = doc.add(`EDGE_CURVE('',${vertices[i]},${vertices[next]},${curve},.T.)`)
            return { edge, controls }
        })
        return { points, vertices, rails }
    })
    const [lower, upper] = caps
    const vertical = doc.add(`VECTOR('',${doc.direction([0, 0, 1])},2.)`)
    const uprights = lower.points.map((point, i) => {
        const line = doc.add(`LINE('',${point},${vertical})`)
        return doc.add(`EDGE_CURVE('',${lower.vertices[i]},${upper.vertices[i]},${line},.T.)`)
    })
    /**
     * Adds a face with directed edge occurrences.
     * @param {string} surface Surface reference.
     * @param {Array<[string,boolean]>} wire Edge reference and forward use.
     * @param {boolean} [forward=true] Face orientation.
     * @returns {string} Face reference.
     */
    function face(surface, wire, forward = true) {
        const edges = wire.map(([edge, sense]) => doc.add(`ORIENTED_EDGE('',*,*,${edge},${sense ? '.T.' : '.F.'})`))
        const loop = doc.add(`EDGE_LOOP('',(${edges.join(',')}))`)
        const bound = doc.add(`FACE_OUTER_BOUND('',${loop},.T.)`)
        return doc.add(`ADVANCED_FACE('',(${bound}),${surface},${forward ? '.T.' : '.F.'})`)
    }
    const sides = lower.rails.map(({ edge, controls }, i) => {
        const grid = controls.map((point, j) => `(${point},${upper.rails[i].controls[j]})`)
        const surface = doc.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',2,1,(${grid.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(2,2),(2.,5.),(0.,2.),.UNSPECIFIED.)`
        )
        return face(surface, [
            [edge, true],
            [uprights[(i + 1) % 4], true],
            [upper.rails[i].edge, false],
            [uprights[i], false]
        ])
    })
    const bottom = face(doc.add(`PLANE('',${doc.frame([0, 0, 0])})`), lower.rails.map(({ edge }) => [edge, false]).reverse(), false)
    const top = face(
        doc.add(`PLANE('',${doc.frame([0, 0, 2])})`),
        upper.rails.map(({ edge }) => [edge, true])
    )
    const shell = doc.add(`CLOSED_SHELL('',(${[...sides, bottom, top].join(',')}))`)
    const solid = doc.add(`MANIFOLD_SOLID_BREP('',${shell})`)
    const representation = doc.add(`ADVANCED_BREP_SHAPE_REPRESENTATION('',(${solid}),${doc.context()})`)
    doc.product('Spline prism', representation)
    return doc.bytes('CONFIG_CONTROL_DESIGN')
}
