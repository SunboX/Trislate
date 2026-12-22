import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/**
 * Revolves a stepped radial profile around the Z axis. Each circular edge belongs to one cylindrical
 * wall and one annular shoulder. The bore closes the profile with a reversed cylindrical face.
 *
 * @param {object} options Dimensions and placement of the shell.
 * @param {number[][]} options.sections Consecutive [outer radius, axial length] pairs in millimetres.
 * @param {number} options.bore Radius of the through hole, smaller than every outer radius.
 * @param {number} [options.phase=0] Initial seam angle in radians.
 * @param {{permutation?: number[], translation?: number[]}} [options.placement={}] Rigid transform of the completed shell.
 * @param {number} [options.lengthPrecision=1e-6] Declared length uncertainty in millimetres.
 * @returns {Uint8Array} STEP shell with two faces per profile section plus the lower annulus and the bore.
 */
export function buildSteppedSleeveFixture({ sections, bore, phase = 0, placement = {}, lengthPrecision = 1e-6 }) {
    const rows = []

    /**
     * Adds one STEP record, returning its identifier for subsequent shared geometry.
     * @param {string} body Entity body without a record number or terminator.
     * @returns {number} One-based entity identifier.
     */
    function add(body) {
        const id = rows.length + 1
        rows.push(`#${id}=${body};`)
        return id
    }

    const z = add("DIRECTION('',(0.,0.,1.))")
    const x = add("DIRECTION('',(1.,0.,0.))")
    const profile = [[bore, 0]]
    let height = 0
    for (const [radius, length] of sections) {
        profile.push([radius, height])
        height += length
        profile.push([radius, height])
    }
    profile.push([bore, height])
    const rings = profile.map(([radius, level], index) => {
        const center = add(`CARTESIAN_POINT('',(0.,0.,${level}))`)
        const frame = add(`AXIS2_PLACEMENT_3D('',#${center},#${z},#${x})`)
        const circle = add(`CIRCLE('',#${frame},${radius})`)
        // Offset neighbouring seams to require a consistent parameter origin along each shared rail.
        const angle = phase + index * 0.37
        const point = add(`CARTESIAN_POINT('',(${radius * Math.cos(angle)},${radius * Math.sin(angle)},${level}))`)
        const vertex = add(`VERTEX_POINT('',#${point})`)
        const edge = add(`EDGE_CURVE('',#${vertex},#${vertex},#${circle},.T.)`)
        return { edge, frame, radius, level }
    })

    /**
     * Uses one circular edge as a positively or negatively oriented wire.
     * @param {number} edge Identifier of the shared circular edge.
     * @param {boolean} forward Whether the occurrence follows the circle parameter.
     * @returns {number} Boundary identifier for the owning face.
     */
    function bound(edge, forward) {
        const occurrence = add(`ORIENTED_EDGE('',*,*,#${edge},${forward ? '.T.' : '.F.'})`)
        const loop = add(`EDGE_LOOP('',(#${occurrence}))`)
        return add(`FACE_BOUND('',#${loop},.T.)`)
    }

    const faces = rings.map((from, index) => {
        const to = rings[(index + 1) % rings.length]
        const wall = from.radius === to.radius
        const surface = add(wall ? `CYLINDRICAL_SURFACE('',#${from.frame},${from.radius})` : `PLANE('',#${from.frame})`)
        const sameSense = wall ? to.level > from.level : to.radius < from.radius
        const start = bound(from.edge, true)
        const end = bound(to.edge, false)
        return add(`ADVANCED_FACE('',(#${start},#${end}),#${surface},${sameSense ? '.T.' : '.F.'})`)
    })
    return buildStepFaceSubsetFixture(rows.join('\n'), faces, placement, { lengthPrecision })
}
