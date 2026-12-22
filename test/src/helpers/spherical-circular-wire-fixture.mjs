import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Builds a spherical face bounded by short great-circle arcs around a pole.
 * @param {object} [options] Sphere placement and arc coordinates.
 * @param {number} [options.radius=1] Sphere radius in millimeters.
 * @param {number} [options.latitudeOffset=0] Offset applied to the arc latitudes.
 * @param {number} [options.axisAngle=0] Rotation of each circle's parameter origin.
 * @param {object} [options.placement={}] Rigid fixture placement.
 * @returns {Uint8Array} Minimal STEP document.
 */
export function buildSphericalCircularWireFixture({ radius = 1, latitudeOffset = 0, axisAngle = 0, placement = {} } = {}) {
    const records = []
    /** Appends one STEP entity and returns its reference. */
    function add(text) {
        records.push(`#${records.length + 1}=${text};`)
        return `#${records.length}`
    }
    /** Appends a point or direction. */
    function coordinate(type, values) {
        return add(`${type}('',(${values.join(',')}))`)
    }
    const origin = coordinate('CARTESIAN_POINT', [0, 0, 0])
    /** Appends the placement of a sphere or circular arc. */
    function frame(z, x) {
        return add(`AXIS2_PLACEMENT_3D('',${origin},${coordinate('DIRECTION', z)},${coordinate('DIRECTION', x)})`)
    }
    const uv = [
        [0.3, 0],
        [-0.3, 0.2],
        [-0.6, 0.4],
        [-1.1, 0.6],
        [-1.6, 0.7],
        [-2.1, 0.6],
        [-3, 0.4],
        [-4, 0.2],
        [-5, 0],
        [-5.8, -0.3]
    ]
    const points = uv.map(([u, latitude]) => {
        const v = latitude + latitudeOffset
        return [Math.cos(v) * Math.cos(u), Math.cos(v) * Math.sin(u), Math.sin(v)].map((value) => value * radius)
    })
    /** Computes the normal of the great circle through two points. */
    function cross(a, b) {
        return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
    }
    const vertices = points.map((point) => add(`VERTEX_POINT('',${coordinate('CARTESIAN_POINT', point)})`))
    const edges = vertices.map((vertex, index) => {
        const next = (index + 1) % vertices.length
        const normal = cross(points[index], points[next])
        const tangent = cross(normal, points[index])
        const tangentLength = Math.hypot(...tangent)
        const x = axisAngle === 0
            ? points[index]
            : points[index].map((value, axis) => value * Math.cos(axisAngle) + ((radius * tangent[axis]) / tangentLength) * Math.sin(axisAngle))
        const circle = add(`CIRCLE('',${frame(normal, x)},${radius})`)
        const edge = add(`EDGE_CURVE('',${vertex},${vertices[next]},${circle},.T.)`)
        return add(`ORIENTED_EDGE('',*,*,${edge},.T.)`)
    })
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const sphere = add(`SPHERICAL_SURFACE('',${frame([0, 0, 1], [1, 0, 0])},${radius})`)
    const face = add(`ADVANCED_FACE('',(${bound}),${sphere},.T.)`)
    const source = `ISO-10303-21;HEADER;ENDSEC;DATA;${records.join('\n')}ENDSEC;END-ISO-10303-21;`
    return buildStepFaceSubsetFixture(source, Number(face.slice(1)), placement, { lengthUnit: 'millimeter' })
}
