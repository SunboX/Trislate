import { stepIntegerArguments } from '../../../step/argument-recovery.mjs'

// Position of the node index list. Triangles, or strips and fans, follow it. A surface set has no
// geometric link, so its lists start one argument earlier than those of a face.
const NODE_LIST_POSITIONS = new Map([
    ['TRIANGULATED_FACE', 5],
    ['COMPLEX_TRIANGULATED_FACE', 5],
    ['TRIANGULATED_SURFACE_SET', 4],
    ['COMPLEX_TRIANGULATED_SURFACE_SET', 4]
])

/**
 * Tells whether an AP242 item carries one stored triangulation of its own.
 * @param {object|null|undefined} item Linked STEP entity.
 * @returns {boolean} Whether the item is a triangulated face or surface set.
 */
export function isTriangulatedItem(item) {
    return NODE_LIST_POSITIONS.has(item?.name)
}

/**
 * Transfers reachable AP242 triangulations without importing an unbound B-Rep link.
 * Node and triangle transfers retain all declared nodes,
 * decode strips in odd/even passes, and omit repeated strip indices.
 * @param {object} item Tessellated face, surface set, shell or solid.
 * @param {Set<number>} consumed Previously transferred face identities.
 * @returns {object[]} Faces carrying stored triangulations.
 */
export function extractTessellatedFaces(item, consumed = new Set()) {
    if (['TESSELLATED_SHELL', 'TESSELLATED_SOLID'].includes(item?.name)) {
        return (item.linkedArgs?.[1] ?? []).flatMap((face) => extractTessellatedFaces(face, consumed))
    }
    if (!isTriangulatedItem(item) || consumed.has(item.id)) {
        return []
    }
    const args = item.linkedArgs
    const coordinates = args?.[1]?.linkedArgs?.[2]
    if (!Array.isArray(coordinates)) {
        return []
    }
    // The index list, or without one the coordinates, gives the nodes. The declared largest index
    // can differ from both, so it neither cuts off nodes nor rejects the triangulation.
    const listPosition = NODE_LIST_POSITIONS.get(item.name)
    const nodeIndices = Array.isArray(args[listPosition]) ? stepIntegerArguments(args[listPosition]) : []
    const positions = nodeIndices.length ? nodeIndices.map((index) => coordinates[Number(index) - 1]) : coordinates
    if (!positions.length || positions.some((point) => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) {
        return []
    }
    const count = positions.length
    const [cells, fans] = args.slice(listPosition + 1)
    let triangles = []
    if (item.name.startsWith('TRIANGULATED')) {
        triangles = Array.isArray(cells) ? cells : []
    } else {
        for (const source of cells ?? []) {
            const strip = stepIntegerArguments(source)
            if (!Array.isArray(strip)) {
                continue
            }
            for (let parity = 0; parity < 2; parity += 1) {
                for (let index = 2 + parity; index < strip.length; index += 2) {
                    if (strip[index] === strip[index - 2] || strip[index] === strip[index - 1]) {
                        continue
                    }
                    triangles.push(parity === 0 ? [strip[index - 2], strip[index], strip[index - 1]] : strip.slice(index - 2, index + 1))
                }
            }
        }
        for (const source of fans ?? []) {
            const fan = stepIntegerArguments(source)
            if (!Array.isArray(fan)) {
                continue
            }
            for (let index = 2; index < fan.length; index += 1) {
                if (fan[index] !== fan[index - 2] && fan[index - 1] !== fan[index - 2]) {
                    triangles.push([fan[0], fan[index], fan[index - 1]])
                }
            }
        }
    }
    const indices = triangles
        .filter(
            (triangle) =>
                Array.isArray(triangle) &&
                triangle.length === 3 &&
                stepIntegerArguments(triangle).every((index) => Number.isInteger(index) && index >= 1 && index <= count)
        )
        .flatMap((triangle) => stepIntegerArguments(triangle).map((index) => index - 1))
    consumed.add(item.id)
    return [
        {
            id: item.id,
            sourceKind: 'tessellated_face',
            sameSense: true,
            surface: { type: item.name, entity: item },
            bounds: [],
            storedTriangulation: { positions, indices }
        }
    ]
}
