import { describeConvexShell } from './convex-shell-orientation.mjs'

/**
 * Traverses the shells in a BREP_WITH_VOIDS and repairs closed-solid orientation.
 * Disconnected open shells retain their connected groups; closed shells share
 * one solid, including its cavities. Failed shell transfers retain empty shapes.
 * @param {object} item STEP BREP_WITH_VOIDS entity.
 * @param {Function} resolveGroups Transfers and heals each shell into connected groups.
 * @param {Function} hasFreeBoundary Tests topological edge ownership.
 * @param {object} options Working-unit transfer options.
 * @returns {object[]} Solid and free-boundary mesh groups.
 */
export function createVoidSolidGroups(item, resolveGroups, hasFreeBoundary, options) {
    const faces = []
    const shellGroups = []
    const emptyShellGroups = []
    let outerHull = null
    let hasOpenShell = false
    for (const [index, shell] of [item.linkedArgs?.[1], ...(item.linkedArgs?.[2] ?? [])].entries()) {
        const groups = resolveGroups(shell)
        const orderedFaces = groups.flatMap((group) => group.faces)
        const open = orderedFaces.length > 0 && hasFreeBoundary(orderedFaces)
        hasOpenShell ||= open
        const hull = open ? null : describeConvexShell(orderedFaces, 1e-7 / options.lengthUnitScale)
        let reverse = index > 0 && !['.T.', true].includes(shell?.linkedArgs?.[3])
        if (index === 0) {
            outerHull = hull
            if (hull) {
                reverse = !hull.outward
            }
        } else if (hull && outerHull?.contains(orderedFaces)) {
            reverse = hull.outward
        }
        for (const group of groups) {
            const oriented = { ...group, faces: group.faces.map((face) => (reverse ? { ...face, computedShellReversed: true } : face)) }
            shellGroups.push(oriented)
            faces.push(...oriented.faces)
        }
        if (shell && !orderedFaces.length) {
            emptyShellGroups.push({ item: shell, kind: 'solid', faces: [], emptyShape: true })
        }
    }
    return [...(hasOpenShell ? shellGroups : faces.length ? [{ item, kind: 'solid', faces }] : []), ...emptyShellGroups]
}
