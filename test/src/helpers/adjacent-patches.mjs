import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds adjacent biquadratic patches with opposite uses of one nonuniformly parameterized quadratic edge.
 * @param {boolean} offsetFirst Whether the support requiring vertex tolerance repair is visited first.
 * @returns {{bytes: Uint8Array, faceIds: number[], sharedId: number}} STEP document, shell order and shared edge identity.
 */
export function buildSharedEdgeFixture(offsetFirst) {
    const records = []

    /**
     * Adds one STEP record to the fixture.
     * @param {string} body Entity body without its identifier.
     * @returns {string} Reference to the new entity.
     */
    function add(body) {
        records.push(`#${records.length + 1}=${body};`)
        return `#${records.length}`
    }

    /**
     * Adds a point in the shared model frame.
     * @param {number[]} xyz Cartesian coordinates in millimeters.
     * @returns {string} STEP point reference.
     */
    function point(xyz) {
        return add(`CARTESIAN_POINT('',(${xyz.join(',')}))`)
    }

    const corners = [-4, 0, 4].flatMap((x) => [
        [x, 0, 0],
        [x, 6, 0]
    ])
    const vertices = corners.map((xyz) => add(`VERTEX_POINT('',${point(xyz)})`))

    /**
     * Adds a straight edge with a quadratic B-spline parameterization.
     * @param {number} start First vertex index.
     * @param {number} end Last vertex index.
     * @param {number[]|null} [control=null] Interior pole for the shared edge. Outer edges use their midpoint.
     * @returns {string} STEP edge reference for reuse by either face.
     */
    function edge(start, end, control = null) {
        const first = corners[start]
        const last = corners[end]
        const poles = [first, control ?? first.map((value, i) => (value + last[i]) / 2), last].map(point)
        // Copying the whole interval recomputes its end as first + (last - first), one ULP above 0.3.
        const knots = control ? '-0.5,0.3' : '0.,1.'
        const curve = add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${poles}),.UNSPECIFIED.,.F.,.F.,(3,3),(${knots}),.UNSPECIFIED.)`)
        return add(`EDGE_CURVE('',${vertices[start]},${vertices[end]},${curve},.T.)`)
    }

    // The off-center pole forces cubic UV interpolation even though the XYZ edge is straight.
    const shared = edge(2, 3, [0, 1.5, 0])

    /**
     * Bounds a four-by-six patch with one raised interior pole.
     * @param {number} x0 Left boundary in millimeters.
     * @param {number} offset Normal displacement of the support relative to its boundary edges, in millimeters.
     * @param {string[]} edges Counterclockwise wire in increasing surface coordinates.
     * @returns {number} STEP face identifier.
     */
    function face(x0, offset, edges) {
        const oriented = edges.map((id) => add(`ORIENTED_EDGE('',*,*,${id},.${x0 === 0 && id === shared ? 'F' : 'T'}.)`))
        const loop = add(`EDGE_LOOP('',(${oriented}))`)
        const bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
        const rows = [0, 1, 2].map((i) => {
            const row = [0, 1, 2].map((j) => point([x0 + 2 * i, 3 * j, (i === 1 && j === 1 ? 1.5 : 0) + offset]))
            return `(${row})`
        })
        const surface = add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',2,2,(${rows}),.UNSPECIFIED.,.F.,.F.,.F.,(3,3),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.)`
        )
        return Number(add(`ADVANCED_FACE('',(${bound}),${surface},.T.)`).slice(1))
    }

    // The left support sits 10 nm above its vertices, enough to require a tolerance increase in both output units.
    const left = face(-4, 1e-5, [edge(0, 2), shared, edge(3, 1), edge(1, 0)])
    const right = face(0, 0, [edge(2, 4), edge(4, 5), edge(5, 3), shared])
    const faceIds = offsetFirst ? [left, right] : [right, left]
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${records.join('\n')}ENDSEC;END-ISO-10303-21;`
    return { bytes: buildStepFaceSubsetFixture(source, faceIds), faceIds, sharedId: Number(shared.slice(1)) }
}
