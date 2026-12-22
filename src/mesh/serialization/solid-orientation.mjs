import { hasFreeShellBoundary } from '../../brep/topology/shells/free-shell-boundary.mjs'

// Classification of the point at infinity starts up to ten probe lines from every face.
const PROBES_PER_FACE = 10
// Barycentric distance to a triangle side below which a hit counts as a boundary hit.
const SIDE_TOLERANCE = 1e-9
// Interior face point selection goes this fraction of the way into a face. Uneven weights
// keep the line away from internal diagonals on symmetric triangulations.
const INNER_FRACTION = 0.41234

/**
 * Checks the orientation of a solid bounded by a single shell.
 *
 * Trace a line through a face interior against its outward normal. Consider the first intersection
 * as the line approaches from infinity. If the line leaves the material there, the orientation
 * places infinity inside the solid, so reverse the shell. A tangent or border hit is ambiguous.
 * Try the next face. Intersect the triangles to apply the same rule to every surface type.
 *
 * When an initial probe indicates inversion, check for free edges and contradictory face probes.
 * Either condition makes reversal ambiguous, so keep the original orientation.
 * @param {{face: object, sample: {positions: number[][], indices: number[]}}[]} entries Sampled faces of the shell in face order.
 * @returns {boolean} Whether the shell has to be reversed.
 */
export function isInvertedClosedShell(entries) {
    for (let probe = 0; probe < PROBES_PER_FACE; probe += 1) {
        for (const { sample } of entries) {
            const transition = probeFace(entries, sample, probe)
            if (transition !== 0) {
                return (
                    transition > 0 &&
                    !hasFreeShellBoundary(entries.map((entry) => entry.face)) &&
                    entries.every((entry) => probeFace(entries, entry.sample, 0) >= 0)
                )
            }
        }
    }
    return false
}

/**
 * Sends one probe line from a face.
 * @param {{sample: {positions: number[][], indices: number[]}}[]} entries Sampled faces of the shell.
 * @param {{positions: number[][], indices: number[]}|null|undefined} sample Face with the start point.
 * @param {number} probe Number of the probe on this face.
 * @returns {-1|0|1} 1 when the line leaves the material at the first hit, -1 when it enters it, 0 when it decides nothing.
 */
function probeFace(entries, sample, probe) {
    const triangle = findLargestTriangle(sample, probe)
    return triangle < 0 ? 0 : classifyFirstHit(entries, sample, triangle)
}

/**
 * Selects the triangle with the largest area, for the first probe in the whole face and for the others in equal parts of its triangle list.
 * @param {{positions: number[][], indices: number[]}|null|undefined} sample Triangulated face.
 * @param {number} probe Number of the probe, which selects the part.
 * @returns {number} Offset of the triangle in the index list, or -1 without a triangle of positive area.
 */
function findLargestTriangle(sample, probe) {
    const positions = sample?.positions
    const indices = sample?.indices
    const count = (indices?.length ?? 0) / 3
    const first = probe === 0 ? 0 : Math.floor((count * (probe - 1)) / (PROBES_PER_FACE - 1))
    const last = probe === 0 ? count : Math.floor((count * probe) / (PROBES_PER_FACE - 1))
    let selected = -1
    let largest = 0
    for (let offset = first * 3; offset < last * 3; offset += 3) {
        const a = positions[indices[offset]]
        const b = positions[indices[offset + 1]]
        const c = positions[indices[offset + 2]]
        const ux = b[0] - a[0]
        const uy = b[1] - a[1]
        const uz = b[2] - a[2]
        const vx = c[0] - a[0]
        const vy = c[1] - a[1]
        const vz = c[2] - a[2]
        const x = uy * vz - uz * vy
        const y = uz * vx - ux * vz
        const z = ux * vy - uy * vx
        const size = x * x + y * y + z * z
        if (size > largest) {
            largest = size
            selected = offset
        }
    }
    return selected
}

/**
 * Finds the first intersection on the line through an inner point of a triangle against its normal.
 * @param {{sample: {positions: number[][], indices: number[]}}[]} entries Sampled faces of the shell.
 * @param {{positions: number[][], indices: number[]}} sample Face with the starting triangle.
 * @param {number} triangle Offset of the starting triangle in the index list.
 * @returns {-1|0|1} 1 when the line leaves the material at the first hit, -1 when it enters it, 0 when the hit is on a border.
 */
function classifyFirstHit(entries, sample, triangle) {
    const a = sample.positions[sample.indices[triangle]]
    const b = sample.positions[sample.indices[triangle + 1]]
    const c = sample.positions[sample.indices[triangle + 2]]
    const startB = INNER_FRACTION * (1 - INNER_FRACTION)
    const startC = 1 - INNER_FRACTION - startB
    const px = INNER_FRACTION * a[0] + startB * b[0] + startC * c[0]
    const py = INNER_FRACTION * a[1] + startB * b[1] + startC * c[1]
    const pz = INNER_FRACTION * a[2] + startB * b[2] + startC * c[2]
    const nx = (b[1] - a[1]) * (c[2] - a[2]) - (b[2] - a[2]) * (c[1] - a[1])
    const ny = (b[2] - a[2]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[2] - a[2])
    const nz = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz)
    const dx = -nx / length
    const dy = -ny / length
    const dz = -nz / length
    // Two directions across the line give every node plane coordinates with the line in the origin.
    const alongX = Math.abs(dx) < 0.6
    const ux = alongX ? 0 : -dz
    const uy = alongX ? dz : 0
    const uz = alongX ? -dy : dx
    const vx = dy * uz - dz * uy
    const vy = dz * ux - dx * uz
    const vz = dx * uy - dy * ux
    let nearest = Infinity
    let transition = 0
    for (const { sample: candidate } of entries) {
        const positions = candidate?.positions
        const indices = candidate?.indices
        for (let offset = 0; offset < (indices?.length ?? 0); offset += 3) {
            const first = positions[indices[offset]]
            const second = positions[indices[offset + 1]]
            const third = positions[indices[offset + 2]]
            const au = (first[0] - px) * ux + (first[1] - py) * uy + (first[2] - pz) * uz
            const bu = (second[0] - px) * ux + (second[1] - py) * uy + (second[2] - pz) * uz
            const cu = (third[0] - px) * ux + (third[1] - py) * uy + (third[2] - pz) * uz
            if ((au > 0 && bu > 0 && cu > 0) || (au < 0 && bu < 0 && cu < 0)) {
                continue
            }
            const av = (first[0] - px) * vx + (first[1] - py) * vy + (first[2] - pz) * vz
            const bv = (second[0] - px) * vx + (second[1] - py) * vy + (second[2] - pz) * vz
            const cv = (third[0] - px) * vx + (third[1] - py) * vy + (third[2] - pz) * vz
            // Twice the signed area across the line: negative where the normal runs against the line.
            const area = (bu - au) * (cv - av) - (bv - av) * (cu - au)
            if (area === 0) {
                continue
            }
            const weightA = (bu * cv - bv * cu) / area
            const weightB = (cu * av - cv * au) / area
            const weightC = 1 - weightA - weightB
            const inside = Math.min(weightA, weightB, weightC)
            if (inside < -SIDE_TOLERANCE) {
                continue
            }
            const parameter =
                weightA * ((first[0] - px) * dx + (first[1] - py) * dy + (first[2] - pz) * dz) +
                weightB * ((second[0] - px) * dx + (second[1] - py) * dy + (second[2] - pz) * dz) +
                weightC * ((third[0] - px) * dx + (third[1] - py) * dy + (third[2] - pz) * dz)
            if (parameter < nearest) {
                nearest = parameter
                transition = inside <= SIDE_TOLERANCE ? 0 : area > 0 ? 1 : -1
            }
        }
    }
    return transition
}
