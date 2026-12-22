import { stepIntegerArguments } from '../../../step/argument-recovery.mjs'

/**
 * Transfers reachable AP242 triangulations without importing an unbound B-Rep link.
 * Node and triangle transfers retain all declared nodes,
 * decode strips in odd/even passes, and omit repeated strip indices.
 * @param {object} item Tessellated face, shell or solid.
 * @param {Set<number>} consumed Previously transferred face identities.
 * @returns {object[]} Faces carrying stored triangulations.
 */
export function extractTessellatedFaces(item, consumed = new Set()) {
    if (['TESSELLATED_SHELL', 'TESSELLATED_SOLID'].includes(item?.name)) {
        return (item.linkedArgs?.[1] ?? []).flatMap((face) => extractTessellatedFaces(face, consumed))
    }
    if (!['TRIANGULATED_FACE', 'COMPLEX_TRIANGULATED_FACE'].includes(item?.name) || consumed.has(item.id)) {
        return []
    }
    const args = item.linkedArgs
    const coordinates = args?.[1]?.linkedArgs?.[2]
    const count = Number(stepIntegerArguments(args)?.[2])
    if (!Array.isArray(coordinates) || !Number.isInteger(count) || count < 1) {
        return []
    }
    const nodeIndices = Array.isArray(args?.[5]) ? stepIntegerArguments(args[5]) : []
    const positions = Array.from({ length: count }, (_, index) => coordinates[nodeIndices.length ? Number(nodeIndices[index]) - 1 : index])
    if (positions.some((point) => !Array.isArray(point) || point.length !== 3 || !point.every(Number.isFinite))) {
        return []
    }
    let triangles = []
    if (item.name === 'TRIANGULATED_FACE') {
        triangles = Array.isArray(args?.[6]) ? args[6] : []
    } else {
        for (const source of args?.[6] ?? []) {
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
        for (const source of args?.[7] ?? []) {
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
