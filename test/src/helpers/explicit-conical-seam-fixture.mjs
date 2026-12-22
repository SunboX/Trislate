import { buildConicalLatitudeFixture } from './conical-latitude-fixture.mjs'

/**
 * Builds a code-owned conical face whose two circular boundaries share a seam edge.
 * @param {object} [options={}] Cone dimensions and wire orientations.
 * @param {number} [options.radius=2.7] Radius at the first latitude.
 * @param {number} [options.height=1.7] Distance between the latitude planes.
 * @param {number} [options.angle=0.37] Cone half angle.
 * @param {boolean} [options.faceSameSense=true] Face orientation.
 * @param {boolean} [options.boundSameSense=true] Wire orientation.
 * @param {boolean} [options.reversedFirst=false] Start the wire on the reversed seam occurrence.
 * @param {boolean} [options.rotated=false] Rotate the frame by a cyclic permutation of the axes.
 * @param {number[]|null} [options.tilt=null] Optional pair of arbitrary rotation angles.
 * @param {number} [options.upperPhase=0] Relative phase of the upper seam vertex.
 * @returns {Uint8Array} Synthetic STEP file.
 */
export function buildExplicitConicalSeamFixture({
    radius = 2.7, height = 1.7, angle = 0.37, faceSameSense = true, boundSameSense = true, reversedFirst = false, rotated = false,
    tilt = null, upperPhase = 0
} = {}) {
    const bytes = buildConicalLatitudeFixture({ radius, height, angle, faceSameSense, rotated: tilt ? false : rotated, phase: 0, upperPhase })
    const upperRadius = radius + height * Math.tan(angle)
    const direction = [upperRadius * Math.cos(upperPhase) - radius, upperRadius * Math.sin(upperPhase), height]
    /** Applies a proper rotation to points and directions in the synthetic frame. */
    const transform = ([x, y, z]) => {
        if (tilt) {
            const [theta, phi] = tilt
            const c = Math.cos(theta), s = Math.sin(theta), a = Math.cos(phi), b = Math.sin(phi)
            return [c * x - s * a * y + s * b * z, s * x + c * a * y - c * b * z, b * y + a * z]
        }
        return rotated ? [z, x, y] : [x, y, z]
    }
    const [x, y, z] = transform(direction)
    const wire = reversedFirst ? '#18,#26,#17,#19' : '#17,#19,#18,#26'
    let contents = new TextDecoder().decode(bytes)
    if (tilt) {
        contents = contents.replace(/#(100|101|102|103|110|111)=(CARTESIAN_POINT|DIRECTION)\('',(\([^;]+)\);/g,
            (whole, id, type, tuple) => `#${id}=${type}('',(${transform(tuple.slice(1, -1).split(',').map(Number)).join(',')}));`)
    }
    contents = contents
        .replace(/#12=ADVANCED_FACE\(''.*?;/, `#12=ADVANCED_FACE('',(#13),#20,.${faceSameSense ? 'T' : 'F'}.);`)
        .replace("#13=FACE_BOUND('',#15,.T.);", `#13=FACE_OUTER_BOUND('',#15,.${boundSameSense ? 'T' : 'F'}.);`)
        .replace("#15=EDGE_LOOP('',(#17));", `#15=EDGE_LOOP('',(${wire}));`)
        .replace(
            "#18=ORIENTED_EDGE('',*,*,#31,.F.);",
            `#18=ORIENTED_EDGE('',*,*,#31,.F.);
#19=ORIENTED_EDGE('',*,*,#32,.T.);
#26=ORIENTED_EDGE('',*,*,#32,.F.);
#32=EDGE_CURVE('',#33,#34,#35,.T.);
#35=LINE('',#102,#36);
#36=VECTOR('',#37,1.0);
#37=DIRECTION('',(${x},${y},${z}));`
        )
    return new TextEncoder().encode(contents)
}
