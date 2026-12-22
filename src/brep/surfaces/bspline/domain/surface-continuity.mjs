/**
 * Tests B-spline surface continuity against C0 continuity.
 * Knot distribution analysis considers multiplicities strictly inside the natural
 * parameter interval. Its First/last active U knot index bounds omit unclamped boundary
 * knots; periodic endpoints are omitted as well, even at a repeated seam.
 * @param {object} surface B-spline surface descriptor.
 * @returns {boolean} Whether either parameter direction is only C0 continuous.
 */
export function isBsplineSurfaceC0(surface) {
    return ['u', 'v'].some((axis) => {
        const degree = surface[`${axis}Degree`]
        const knots = surface[`${axis}KnotVector`] ?? []
        const domain = surface[`${axis}Domain`] ?? [knots[degree], knots.at(-degree - 1)]
        const multiplicities = new Map()
        for (const knot of knots) {
            multiplicities.set(knot, (multiplicities.get(knot) ?? 0) + 1)
        }
        return [...multiplicities].some(([knot, count]) => knot > domain[0] && knot < domain[1] && count >= degree)
    })
}
