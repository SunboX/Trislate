import { GeneratedStepFaces } from './generated-step-faces.mjs'

/**
 * Builds a cylinder with a spatially closed boundary that advances one full turn in parameter space.
 * @param {object} [options={}] Dimensions in millimeters and angles in radians.
 * @param {number} [options.radius=3.25] Cylinder radius.
 * @param {number} [options.height=8.5] Separation of the two circular supports.
 * @param {number} [options.angle=1.27] Lower arc span, strictly between zero and one turn.
 * @param {number} [options.phase=0] Azimuth of the first vertex.
 * @param {boolean} [options.damagedContext=false] Supply an invalid context reference for the upper pcurve.
 * @returns {Uint8Array} An open cylindrical trim in a single-face STEP surface model.
 */
export function buildOpenCylinderFixture({ radius = 3.25, height = 8.5, angle = 1.27, phase = 0, damagedContext = false } = {}) {
    const doc = new GeneratedStepFaces()
    const surface = doc.add(`CYLINDRICAL_SURFACE('',${doc.placement()},${radius})`)
    const start = [radius * Math.cos(phase), radius * Math.sin(phase), 0]
    const next = [radius * Math.cos(phase + angle), radius * Math.sin(phase + angle), 0]
    const upper = [next[0], next[1], height]
    const end = [start[0], start[1], height]
    let upperSupport = doc.add(`CIRCLE('',${doc.placement([0, 0, height])},${radius})`)
    if (damagedContext) {
        // An unreadable UV context must leave the 3D circle available to the face mesher.
        const vector = doc.add(`VECTOR('',${doc.direction([1, 0])},1.)`)
        const line = doc.add(`LINE('',${doc.point([0, height])},${vector})`)
        const definition = doc.add(`DEFINITIONAL_REPRESENTATION('',(${line}),#?)`)
        const pcurve = doc.add(`PCURVE('',${surface},${definition})`)
        upperSupport = doc.add(`SURFACE_CURVE('',${upperSupport},(${pcurve}),.CURVE_3D.)`)
    }
    // Both arcs follow increasing azimuth. The upper one covers the complement of the lower one.
    const wire = [doc.arc([0, 0, 0], radius, start, next), doc.line(next, upper), doc.edge(upperSupport, upper, end), doc.line(end, start)]
    doc.face(surface, [wire])
    return doc.bytes()
}
