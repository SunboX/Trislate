import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/** Closes an existing circular arc into a cylinder while preserving its two real spline neighbors and their shared vertex tolerances. */
export function addCylinderToArc(source, neighborIds, arcId) {
    const subset = new TextDecoder().decode(buildStepFaceSubsetFixture(source, neighborIds))
    const entities = StepEntityLinker.link(parseStep(subset)).entities
    const [, start, end, circle] = entities.get(arcId).linkedArgs
    const [, placement, radius] = circle.linkedArgs
    const [, origin, axis, reference] = placement.linkedArgs
    const center = origin.linkedArgs[1].map((v, i) => v + 4 * radius * axis.linkedArgs[1][i])
    const point = center.map((v, i) => v + radius * reference.linkedArgs[1][i])
    let id = Math.max(...entities.keys())
    const rows = []
    /** Adds an independent STEP entity and returns its reference. */
    function add(body) {
        rows.push(`#${++id}=${body};`)
        return `#${id}`
    }
    const complement = add(`EDGE_CURVE('',#${end.id},#${start.id},#${circle.id},.T.)`)
    const arc = add(`ORIENTED_EDGE('',*,*,#${arcId},.T.)`)
    const otherArc = add(`ORIENTED_EDGE('',*,*,${complement},.T.)`)
    const base = add(`EDGE_LOOP('',(${arc},${otherArc}))`)
    const topPoint = add(`CARTESIAN_POINT('',(${point.join(',')}))`)
    const topVertex = add(`VERTEX_POINT('',${topPoint})`)
    const topCenter = add(`CARTESIAN_POINT('',(${center.join(',')}))`)
    const topFrame = add(`AXIS2_PLACEMENT_3D('',${topCenter},#${axis.id},#${reference.id})`)
    const topCircle = add(`CIRCLE('',${topFrame},${Number.isInteger(radius) ? radius + '.' : radius})`)
    const closedEdge = add(`EDGE_CURVE('',${topVertex},${topVertex},${topCircle},.T.)`)
    const reversed = add(`ORIENTED_EDGE('',*,*,${closedEdge},.F.)`)
    const top = add(`EDGE_LOOP('',(${reversed}))`)
    const lowerBound = add(`FACE_BOUND('',${base},.T.)`)
    const upperBound = add(`FACE_BOUND('',${top},.T.)`)
    const surface = add(`CYLINDRICAL_SURFACE('',#${placement.id},${Number.isInteger(radius) ? radius + '.' : radius})`)
    add(`ADVANCED_FACE('',(${lowerBound},${upperBound}),${surface},.T.)`)
    const data = subset.replace('ENDSEC;\nEND-ISO', `${rows.join('\n')}\nENDSEC;\nEND-ISO`)
    return { bytes: buildStepFaceSubsetFixture(data, [id, ...neighborIds], {}, { lengthPrecision: 0.03 }), faceId: id }
}

/** Adds cylindrical wires from points in (angle, fraction of the existing rail separation). Consecutive nodes form latitudes or meridians. */
export function replaceCylindricalWirePaths(bytes, { upperPath, holes = [], boundOrder } = {}) {
    let source = new TextDecoder().decode(bytes)
    const entities = StepEntityLinker.link(parseStep(source)).entities
    const face = Array.from(entities.values()).find(
        (entity) => entity.name === 'ADVANCED_FACE' && entity.linkedArgs[2].name === 'CYLINDRICAL_SURFACE'
    )
    const [, bounds, surface] = face.linkedArgs
    const [, frame, radius] = surface.linkedArgs
    const [, center, axis, ref] = frame.linkedArgs
    const origin = center.linkedArgs[1],
        z = unit(axis.linkedArgs[1]),
        y = unit(cross(z, ref.linkedArgs[1])),
        x = unit(cross(y, z))
    const topVertex = bounds[1].linkedArgs[1].linkedArgs[1][0].linkedArgs[3].linkedArgs[1]
    const height = topVertex.linkedArgs[1].linkedArgs[1].reduce((n, coord, i) => n + (coord - origin[i]) * z[i], 0)
    const wires = bounds.map((bound) => '#' + bound.id)
    const rows = [],
        circles = new Map()
    let last = Math.max(...entities.keys())
    /** Allocates a free STEP identity and preserves physical references shared by occurrences. */
    function add(body) {
        const ref = '#' + ++last
        rows.push(ref + '=' + body + ';')
        return ref
    }
    /** Constructs a vertex on the exact working cylinder, independently of the library under test. */
    function addPoint(point) {
        return add("CARTESIAN_POINT('',(" + point.map(real).join(',') + '))')
    }
    /** Reuses a circle basis for all arcs of the same altitude. */
    function latitude(v) {
        let curve = circles.get(v)
        if (!curve) {
            const center = addPoint(origin.map((coordinate, i) => coordinate + v * height * z[i]))
            const placement = add("AXIS2_PLACEMENT_3D(''," + [center, '#' + axis.id, '#' + ref.id].join(',') + ')')
            curve = add("CIRCLE(''," + placement + ',' + real(radius) + ')')
            circles.set(v, curve)
        }
        return curve
    }
    /** Constructs one closed loop in stable occurrence order, with optional reversed STEP storage and equivalent boundary sense. */
    function addLoop(points, reverse, reuseTop) {
        const nodes = points.slice(0, -1).map(([u, v], index) => {
            if (index === 0 && reuseTop) return { vertex: '#' + topVertex.id, point: '#' + topVertex.linkedArgs[1].id }
            const point = addPoint(
                origin.map((coordinate, i) => coordinate + radius * (Math.cos(u) * x[i] + Math.sin(u) * y[i]) + v * height * z[i])
            )
            return { vertex: add("VERTEX_POINT(''," + point + ')'), point }
        })
        const edges = nodes.map((a, i) => {
            const b = nodes[(i + 1) % nodes.length]
            const [u, v] = points[i],
                [nextU, nextV] = points[i + 1]
            if (u !== nextU && v !== nextV) throw new Error('Each fixture edge must be a latitude or a meridian')
            const forward = v === nextV ? nextU > u : nextV > v
            const first = forward ? a : b,
                second = forward ? b : a
            let curve
            if (v === nextV) curve = latitude(v)
            else {
                const direction = add("DIRECTION('',(" + z.map(real).join(',') + '))')
                const vector = add("VECTOR(''," + direction + ',1.)')
                curve = add("LINE(''," + first.point + ',' + vector + ')')
            }
            return { edge: add("EDGE_CURVE(''," + [first.vertex, second.vertex, curve].join(',') + ',.T.)'), forward }
        })
        const ordered = reverse ? edges.toReversed() : edges
        const oriented = ordered.map(({ edge, forward }) =>
            add("ORIENTED_EDGE('',*,*," + edge + ',' + (forward !== reverse ? '.T.' : '.F.') + ')')
        )
        return add("EDGE_LOOP('',(" + oriented.join(',') + '))')
    }
    if (upperPath) {
        const wire = addLoop(upperPath, true, true)
        source = source.replace(
            new RegExp('^#' + bounds[1].id + '\\s*=([^;]*);', 'm'),
            '#' + bounds[1].id + "=FACE_BOUND(''," + wire + ',.T.);'
        )
    }
    for (const hole of holes) {
        const loop = addLoop(hole.points, hole.reversed === true, false)
        wires.push(add("FACE_BOUND(''," + loop + ',' + (hole.reversed ? '.F.' : '.T.') + ')'))
    }
    const ordered = boundOrder ? boundOrder.map((i) => wires[i]) : wires
    const faceSense = face.linkedArgs[3] === true || face.linkedArgs[3] === '.T.' ? '.T.' : '.F.'
    source = source.replace(
        new RegExp('^#' + face.id + '\\s*=([^;]*);', 'm'),
        '#' + face.id + "=ADVANCED_FACE('',(" + ordered.join(',') + '),#' + surface.id + ',' + faceSense + ');'
    )
    return new TextEncoder().encode(source.replace(/ENDSEC;\s*END-ISO-10303-21;\s*$/, rows.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;'))
}

/** Returns a unit direction for the fixture's local coordinate frame. */
function unit(vector) {
    const length = Math.hypot(...vector)
    return vector.map((value) => value / length)
}

/** Computes a right-handed orthogonal local frame from the STEP placement directions. */
function cross(a, b) {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

/** Writes an ISO 10303 REAL parameter with a decimal point and numeric exponent. */
function real(value) {
    return Number.isInteger(value) ? value + '.' : String(value).replace('e', 'E')
}

/**
 * Adds a coplanar circular face sharing each candidate arc of a generated rail.
 * Equal geometry can be encoded with either bound direction and shell face order.
 * @param {Uint8Array|string} input Synthetic cylinder built by replaceCylindricalWirePaths.
 * @param {{boundIndex?: number, first?: boolean, reversed?: boolean}} options Planar co-owner placement and traversal.
 * @returns {Array<{bytes:Uint8Array, edgeId:number, faceId:number}>} Cases with one genuinely shared source edge each.
 */
export function attachPlanarCapsToRailArcs(input, { boundIndex = 1, first = false, reversed = false } = {}) {
    const source = typeof input === 'string' ? input : new TextDecoder().decode(input)
    const entities = StepEntityLinker.link(parseStep(source)).entities
    const shell = [...entities.values()].find((entity) => entity.name === 'OPEN_SHELL')
    const face = shell.linkedArgs[1].find((entity) => entity.linkedArgs[2].name === 'CYLINDRICAL_SURFACE')
    const occurrences = face.linkedArgs[1][boundIndex].linkedArgs[1].linkedArgs[1]
    return occurrences
        .map((occurrence) => occurrence.linkedArgs[3])
        .filter((edge) => edge.linkedArgs[3].name === 'CIRCLE')
        .map((edge) => {
            const [, start, end, circle] = edge.linkedArgs
            let id = Math.max(...entities.keys())
            const additions = []
            /** Appends a generated entity and returns its STEP reference. */
            function add(value) {
                additions.push('#' + ++id + '=' + value + ';')
                return '#' + id
            }
            const complement = add(`EDGE_CURVE('',#${end.id},#${start.id},#${circle.id},.T.)`)
            const sense = reversed ? '.F.' : '.T.'
            const shared = add(`ORIENTED_EDGE('',*,*,#${edge.id},${sense})`)
            const closing = add(`ORIENTED_EDGE('',*,*,${complement},${sense})`)
            const wire = add(`EDGE_LOOP('',(${reversed ? [closing, shared] : [shared, closing]}))`)
            const bound = add(`FACE_OUTER_BOUND('',${wire},${sense})`)
            const plane = add(`PLANE('',#${circle.linkedArgs[1].id})`)
            const cap = add(`ADVANCED_FACE('',(${bound}),${plane},.T.)`)
            const faces = shell.linkedArgs[1].map((entity) => '#' + entity.id)
            if (first) faces.unshift(cap)
            else faces.push(cap)
            const text = source
                .replace(new RegExp('^#' + shell.id + '\\s*=[^;]*;', 'm'), `#${shell.id}=OPEN_SHELL('',(${faces}));`)
                .replace(/ENDSEC;\s*END-ISO-10303-21;\s*$/, additions.join('\n') + '\nENDSEC;\nEND-ISO-10303-21;')
            return { bytes: new TextEncoder().encode(text), edgeId: edge.id, faceId: id }
        })
}
