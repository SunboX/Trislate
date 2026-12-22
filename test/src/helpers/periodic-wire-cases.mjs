import { GeneratedStepFaces } from './generated-step-faces.mjs'

const period = 2 * Math.PI

/** Constructs STEP shells with controlled differences between spatial and parametric wire closure. */
export class PeriodicWireCases {
    /**
     * Encodes a spatial or parametric line whose parameter increases in the given direction.
     * @param {GeneratedStepFaces} step Document being assembled.
     * @param {number[]} start Origin of the line.
     * @param {number[]} direction Two or three direction components.
     * @returns {string} STEP line reference.
     */
    static #line(step, start, direction) {
        const vector = step.add(`VECTOR('',${step.direction(direction)},1.)`)
        return step.add(`LINE('',${step.point(start)},${vector})`)
    }

    /**
     * Attaches one or two UV lines on the same support to a physical curve.
     * @param {GeneratedStepFaces} step Document being assembled.
     * @param {string} support Surface reference.
     * @param {string} spatial Physical curve reference.
     * @param {number[][][]} lines UV origin and direction for each occurrence.
     * @param {boolean} [preferUv=false] Whether the first pcurve is the master representation.
     * @returns {string} A surface curve, or the unchanged physical curve when no pcurve was supplied.
     */
    static #attach(step, support, spatial, lines, preferUv = false) {
        if (lines.length === 0) {
            return spatial
        }
        const context = step.add("(GEOMETRIC_REPRESENTATION_CONTEXT(2)PARAMETRIC_REPRESENTATION_CONTEXT()REPRESENTATION_CONTEXT('',''))")
        const pcurves = lines.map(([origin, direction]) => {
            const line = this.#line(step, origin, direction)
            const representation = step.add(`DEFINITIONAL_REPRESENTATION('',(${line}),${context})`)
            return step.add(`PCURVE('',${support},${representation})`)
        })
        return step.add(`SURFACE_CURVE('',${spatial},(${pcurves}),.${preferUv ? 'PCURVE_S1' : 'CURVE_3D'}.)`)
    }

    /**
     * Builds a cylinder with a partial or full angular interval and a choice of seam encodings.
     * @param {object} [options={}] Dimensions, orientation and wire topology.
     * @param {number} [options.radius=3.4] Cylinder radius in millimetres.
     * @param {number} [options.height=4.7] Cylinder height in millimetres.
     * @param {number} [options.sweep=2*Math.PI] Angular span of the lower arc in radians.
     * @param {number} [options.phase=0] Initial meridian angle in radians.
     * @param {boolean} [options.split=false] Whether to subdivide the circular trims.
     * @param {'distinct'|'shared'|'spline'} [options.seam='distinct'] Meridian reuse. A shared seam requires a full turn.
     * @param {'none'|'exact'|'shifted'|'skewed'} [options.pcurves='none'] UV line representation on the meridian.
     * @param {boolean} [options.reverse=false] Whether the boundary is traversed backwards.
     * @param {boolean} [options.complement=false] Whether the upper arc covers the rest of the angular period.
     * @returns {Uint8Array} Single trimmed cylinder in an open shell.
     */
    static cylinder({
        radius = 3.4,
        height = 4.7,
        sweep = period,
        phase = 0,
        split = false,
        seam = 'distinct',
        pcurves = 'none',
        reverse = false,
        complement = false
    } = {}) {
        const step = new GeneratedStepFaces()
        const support = step.add(`CYLINDRICAL_SURFACE('',${step.placement()},${radius})`)
        const end = phase + sweep
        const supplied = pcurves !== 'none'
        /**
         * Evaluates one rim point. A full turn must reference exactly the same topological vertex.
         * @param {number} u Azimuth.
         * @param {number} z Elevation.
         * @returns {number[]} Cartesian point.
         */
        function point(u, z) {
            const angle = u === end && sweep === period ? phase : u
            return [radius * Math.cos(angle), radius * Math.sin(angle), z]
        }
        const breaks = split ? [phase, phase + 0.41 * sweep, end] : [phase, end]
        const rims = [0, height].map((z) => {
            const circle = step.add(`CIRCLE('',${step.placement([0, 0, z])},${radius})`)
            const trim = this.#attach(step, support, circle, supplied ? [[[0, z], [1, 0]]] : [])
            if (complement && z === height) {
                return [step.edge(trim, point(end, z), point(phase, z))]
            }
            return breaks.slice(1).map((u, i) => step.edge(trim, point(breaks[i], z), point(u, z)))
        })
        const lower = point(end, 0)
        const upper = point(end, height)
        const rail = seam === 'spline'
            ? step.cubic([lower, point(end, 0.25 * height), point(end, 0.62 * height), upper])
            : this.#line(step, lower, [0, 0, 1])
        const tracks = []
        if (supplied) {
            // The first defect is equivalent modulo a period. The second cannot be corrected by translation.
            const u = pcurves === 'shifted' ? end + period : end
            const direction = pcurves === 'skewed' ? [0.19, 1] : [0, 1]
            tracks.push([[u, 0], direction])
            if (seam !== 'distinct') {
                tracks.push([[phase, 0], [0, 1]])
            }
        }
        const right = step.edge(this.#attach(step, support, rail, tracks), lower, upper)
        let left = right
        if (seam === 'distinct') {
            const line = this.#line(step, point(phase, 0), [0, 0, 1])
            const curve = this.#attach(step, support, line, supplied ? [[[phase, 0], [0, 1]]] : [])
            left = step.edge(curve, point(phase, 0), point(phase, height))
        }
        const top = complement ? rims[1] : GeneratedStepFaces.reverse(rims[1])
        const loop = [...rims[0], right, ...top, ...GeneratedStepFaces.reverse([left])]
        step.face(support, [reverse ? GeneratedStepFaces.reverse(loop) : loop])
        return step.bytes()
    }

    /**
     * Generates two distinct, tangent cylinder surfaces sharing a physical latitude.
     * @param {number} radius Common radius in millimetres.
     * @returns {Uint8Array} Adjacent cylinder faces with opposite occurrences of one circle.
     */
    static stacked(radius) {
        const step = new GeneratedStepFaces()
        const circles = [-2.7, 0.4, 3.9].map((z) => step.arc([0, 0, z], radius, [radius, 0, z], [radius, 0, z]))
        for (const i of [0, 1]) {
            const support = step.add(`CYLINDRICAL_SURFACE('',${step.placement()},${radius})`)
            step.face(support, [[circles[i]], GeneratedStepFaces.reverse([circles[i + 1]])])
        }
        return step.bytes()
    }

    /**
     * Builds a cylindrical spline with geometrically coincident end columns but no declared periodicity.
     * @param {boolean} transpose Whether V is angular.
     * @param {number} radius Radius in millimetres.
     * @param {number} height Distance between rims in millimetres.
     * @returns {Uint8Array} Single face with two pcurves attached to a reused straight meridian.
     */
    static spline(transpose, radius, height) {
        const step = new GeneratedStepFaces()
        // Each quadratic spans a 60-degree arc. Intersecting its end tangents fixes the middle pole.
        const count = 6
        const rows = Array.from({ length: 2 * count + 1 }, (_, i) => {
            const angle = i === count * 2 ? 0 : i * Math.PI / count
            const radial = i % 2 === 0 ? radius : radius / Math.cos(Math.PI / count)
            return [0, height].map((z) => step.point([radial * Math.cos(angle), radial * Math.sin(angle), z]))
        })
        const grid = transpose ? [0, 1].map((index) => rows.map((row) => row[index])) : rows
        const knots = Array.from({ length: count + 1 }, (_, i) => i * period / count)
        const mult = knots.map((_, i) => i === 0 || i === count ? 3 : 2)
        const degrees = transpose ? [1, 2] : [2, 1]
        const multiplicities = transpose ? `(2,2),(${mult})` : `(${mult}),(2,2)`
        const values = transpose ? `(0.,${height}),(${knots})` : `(${knots}),(0.,${height})`
        const support = step.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',${degrees},(${grid.map((row) => `(${row})`)}),.UNSPECIFIED.,.F.,.F.,.F.,` +
            `${multiplicities},${values},.UNSPECIFIED.)`
        )
        /**
         * Maps a value or direction to the declared parameter orientation.
         * @param {number} u Angular component.
         * @param {number} v Axial component.
         * @returns {number[]} UV point or direction.
         */
        const uv = (u, v) => transpose ? [v, u] : [u, v]
        const [bottom, top] = [0, height].map((z) => {
            const circle = step.add(`CIRCLE('',${step.placement([0, 0, z])},${radius})`)
            const curve = this.#attach(step, support, circle, [[uv(0, z), uv(1, 0)]])
            return step.edge(curve, [radius, 0, z], [radius, 0, z])
        })
        const line = this.#line(step, [radius, 0, 0], [0, 0, 1])
        const tracks = [period, 0].map((u) => [uv(u, 0), uv(0, 1)])
        const seam = step.edge(this.#attach(step, support, line, tracks), [radius, 0, 0], [radius, 0, height])
        const wire = [bottom, seam, ...GeneratedStepFaces.reverse([seam, top])]
        // Swapping the parameter axes reverses the orientation of the support.
        step.face(support, [transpose ? GeneratedStepFaces.reverse(wire) : wire])
        return step.bytes()
    }

    /**
     * Sweeps a quadratic profile whose lower endpoint is just off the axis.
     * @param {number} gap Lower rim radius in millimetres.
     * @param {boolean} [open=false] Whether to sweep a profile normal to the axis, keeping only the chord as a trim.
     * @returns {Uint8Array} Revolved face with a very small circular base.
     */
    static pin(gap, open = false) {
        const step = new GeneratedStepFaces()
        const profile = open
            ? [[gap, 0, 0], [1.9, 1.3, 0], [3.7, 0, 0]]
            : [[gap, 0, 0], [2.4, 0, 0.41], [3.7, 0, 2.6]]
        const controls = profile.map((p) => step.point(p))
        const curve = step.add(`B_SPLINE_CURVE_WITH_KNOTS('',2,(${controls}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`)
        const axis = step.add(`AXIS1_PLACEMENT('',${step.point([0, 0, 0])},${step.direction([0, 0, 1])})`)
        const support = step.add(`SURFACE_OF_REVOLUTION('',${curve},${axis})`)
        if (open) {
            step.face(support, [[step.line(profile[0], profile[2])]])
            return step.bytes()
        }
        const lower = step.arc([0, 0, 0], gap, profile[0], profile[0])
        const upper = step.arc([0, 0, 2.6], 3.7, profile[2], profile[2])
        const seam = step.edge(curve, profile[0], profile[2])
        step.face(support, [[lower, seam, ...GeneratedStepFaces.reverse([seam, upper])]])
        return step.bytes()
    }

    /**
     * Draws a bow tie on a bilinear spline with its UV crossing between four distinct corners.
     * @param {number} width Width of the support in millimetres.
     * @param {number} height Height of the support in millimetres.
     * @returns {Uint8Array} Face with crossing straight lines and corresponding 2D curves.
     */
    static crossed(width, height) {
        const step = new GeneratedStepFaces()
        const points = [[0, 0, 0], [width, height, 0], [width, 0, 0], [0, height, 0]]
        const [a, b, c, d] = points.map((point) => step.point(point))
        const support = step.add(
            `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${a},${d}),(${c},${b})),.PLANE_SURF.,.F.,.F.,.F.,` +
            `(2,2),(2,2),(0.,${width}),(0.,${height}),.UNSPECIFIED.)`
        )
        const wire = points.map((start, index) => {
            const end = points[(index + 1) % points.length]
            const delta = end.map((value, i) => value - start[i])
            const line = this.#line(step, start, delta)
            const pcurve = this.#attach(step, support, line, [[start.slice(0, 2), delta.slice(0, 2)]], true)
            return step.edge(pcurve, start, end)
        })
        step.face(support, [wire])
        return step.bytes()
    }

    /**
     * Gives all four corners of a doubly periodic UV rectangle different vertices at the same spatial point.
     * @param {number} major Distance from the axis to the minor-circle center.
     * @param {number} minor Tube radius, greater than the major radius for a spindle.
     * @param {number} [digits=6] Decimal places retained in the angular limits.
     * @returns {Uint8Array} Degenerate spatial loop with four nonempty UV sides.
     */
    static spindle(major, minor, digits = 6) {
        const step = new GeneratedStepFaces()
        const support = step.add(`TOROIDAL_SURFACE('',${step.placement()},${major},${minor})`)
        const xyz = [major + minor, 0, 0]
        const vertices = Array.from({ length: 4 }, () => step.add(`VERTEX_POINT('',${step.point(xyz)})`))
        // Rounded UV limits leave the pcurve endpoints slightly inconsistent with exact spatial closure.
        const limit = Number(period.toFixed(digits))
        const corners = [[0, 0], [limit, 0], [limit, limit], [0, limit]]
        const wire = corners.map((uv, index) => {
            const next = (index + 1) % corners.length
            const [u, v] = corners[next].map((value, i) => Math.sign(value - uv[i]))
            const spatial = this.#line(step, xyz, [0, u, v])
            const curve = this.#attach(step, support, spatial, [[uv, [u, v]]], true)
            return [step.add(`EDGE_CURVE('',${vertices[index]},${vertices[next]},${curve},.T.)`), true]
        })
        step.face(support, [wire])
        return step.bytes()
    }
}
