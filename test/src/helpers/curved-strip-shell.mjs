import { GeneratedStepFaces } from './generated-step-faces.mjs'

/**
 * Builds adjoining strips on two vertically stacked cubic cylinders. Their common
 * trim crosses the support at a slope, so the two faces need different UV curves
 * for the same spatial edge. Both supports nearly close in U outside the trimmed patch.
 * @param {number} [slope=0.15] Height change along each boundary in model units.
 * @returns {Uint8Array} STEP representation of the shared trims and their supports.
 */
export function buildCurvedStripShell(slope = 0.15) {
    const model = new GeneratedStepFaces()
    const section = [
        [5, 0],
        [-4, 8],
        [-4, -8],
        [5, 0]
    ]

    /**
     * Evaluates the cubic at the parameter of a rail point.
     * @param {number} t Unit parameter within the trimmed half of the section.
     * @param {number} height Starting elevation of the rail.
     * @returns {number[]} Point in millimeters.
     */
    function position(t, height) {
        const u = 0.125 + 0.5 * t
        const v = 1 - u
        const weights = [v ** 3, 3 * v * v * u, 3 * v * u * u, u ** 3]
        const point = [0, 1].map((axis) => section.reduce((sum, pole, index) => sum + weights[index] * pole[axis], 0))
        return [...point, height + slope * t]
    }

    const rails = [0, 2, 4].map((z) =>
        model.edge(
            model.interpolated((t) => position(t, z), 0, 1, 1),
            position(0, z),
            position(1, z)
        )
    )
    for (const [index, offset] of [0, 2].entries()) {
        // Separate the end columns by 0.1 micrometers so closure tests see a small gap at the support seam.
        const rows = section.map(
            ([x, y], column) =>
                '(' + [-0.5, 1, 2.5].map((z) => model.point([x, y, z + offset + (column === 3 ? 0.0001 : 0)])).join(',') + ')'
        )
        const surface = model.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',3,2,(${rows.join(',')}),.UNSPECIFIED.,.F.,.F.,.F.,(4,4),(3,3),(0.,1.),(0.,1.),.UNSPECIFIED.)`
        )
        const right = model.line(position(1, offset), position(1, offset + 2))
        const left = model.line(position(0, offset + 2), position(0, offset))
        model.face(surface, [[rails[index], right, [rails[index + 1][0], false], left]])
    }
    return model.bytes()
}
