import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'

/** Build a planar B-spline face bounded by arc segments and a B-spline chord. */
export function buildArcBsplineFixture({ count = 3, reversed = false, radius = 0.7, span = 1.5 * Math.PI } = {}) {
    const rows = []
    let id = 0
    const add = (s) => {
        const ref = `#${++id}`
        rows.push(`${ref}=${s};`)
        return ref
    }
    const scalar = (x) => Number(x).toExponential(17)
    const pt = (xyz) => add(`CARTESIAN_POINT('',(${xyz.map(scalar).join(',')}))`)
    const dir = (xyz) => add(`DIRECTION('',(${xyz.map(scalar).join(',')}))`)
    const poles = [
        [-1, -1, 0],
        [-1, 1, 0],
        [1, -1, 0],
        [1, 1, 0]
    ].map(pt)
    const surface = add(
        `B_SPLINE_SURFACE_WITH_KNOTS('',1,1,((${poles[0]},${poles[1]}),(${poles[2]},${poles[3]})),.UNSPECIFIED.,.F.,.F.,.F.,(2,2),(2,2),(0.,1.),(0.,1.),.UNSPECIFIED.)`
    )
    const frame = add(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`)
    const circle = add(`CIRCLE('',${frame},${scalar(radius)})`)
    const points = Array.from({ length: count + 1 }, (_, i) => [
        radius * Math.cos((span * i) / count),
        radius * Math.sin((span * i) / count),
        0
    ])
    const vertices = points.map((p) => add(`VERTEX_POINT('',${pt(p)})`))
    const edges = []
    for (let i = 0; i < count; i++) {
        const edge = add(`EDGE_CURVE('',${vertices[i]},${vertices[i + 1]},${circle},.T.)`)
        edges.push(add(`ORIENTED_EDGE('',*,*,${edge},.T.)`))
    }
    const chord = add(
        `B_SPLINE_CURVE_WITH_KNOTS('',1,(${pt(points.at(-1))},${pt(points[0])}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)`
    )
    const edge = add(`EDGE_CURVE('',${vertices.at(-1)},${vertices[0]},${chord},.T.)`)
    edges.push(add(`ORIENTED_EDGE('',*,*,${edge},.T.)`))
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`)
    const bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.${reversed ? 'F' : 'T'}.)`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`, Number(face.slice(1)))
}

/** Builds a planar semicircle closed by a subdivided rectangular side. */
export function buildPlanarArcFixture({ lineCount = 3, reverseCircle = false, reverseWire = false, reversed = false, radius = 0.7 } = {}) {
    const rows = []
    let id = 0
    const add = (s) => {
        const ref = `#${++id}`
        rows.push(`${ref}=${s};`)
        return ref
    }
    const scalar = (x) => Number(x).toExponential(17)
    const pt = (xyz) => add(`CARTESIAN_POINT('',(${xyz.map(scalar).join(',')}))`)
    const dir = (xyz) => add(`DIRECTION('',(${xyz.map(scalar).join(',')}))`)
    const planeFrame = add(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`)
    const surface = add(`PLANE('',${planeFrame})`)
    const circleFrame = add(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, reverseCircle ? -1 : 1])},${dir([1, 0, 0])})`)
    const circle = add(`CIRCLE('',${circleFrame},${scalar(radius)})`)
    const coords = [
        [radius, 0, 0],
        [-radius, 0, 0],
        [-radius, -radius, 0]
    ]
    for (let i = 1; i <= lineCount - 2; i++) coords.push([-radius + (2 * radius * i) / (lineCount - 2), -radius, 0])
    const points = coords.map(pt),
        vertices = points.map((p) => add(`VERTEX_POINT('',${p})`))
    const rawEdges = [add(`EDGE_CURVE('',${vertices[0]},${vertices[1]},${circle},.${reverseCircle ? 'F' : 'T'}.)`)]
    for (let i = 1; i < coords.length; i++) {
        const j = (i + 1) % coords.length,
            delta = coords[j].map((v, k) => v - coords[i][k])
        const vector = add(`VECTOR('',${dir(delta)},1.)`),
            line = add(`LINE('',${points[i]},${vector})`)
        rawEdges.push(add(`EDGE_CURVE('',${vertices[i]},${vertices[j]},${line},.T.)`))
    }
    const ordered = reverseWire ? rawEdges.toReversed() : rawEdges
    const edges = ordered.map((edge) => add(`ORIENTED_EDGE('',*,*,${edge},.${reverseWire ? 'F' : 'T'}.)`))
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`),
        bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.${reversed ? 'F' : 'T'}.)`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`, Number(face.slice(1)))
}

/** Builds a planar face with curved and linear B-spline edges and subdivided lines. */
export function buildPlanarSplineFixture({ lineCount = 5, oneArc = false, reverseWire = false, reversed = false, radius = 0.8 } = {}) {
    const rows = []
    let id = 0
    const add = (s) => {
        const ref = `#${++id}`
        rows.push(`${ref}=${s};`)
        return ref
    }
    const scalar = (x) => Number(x).toExponential(17),
        pt = (xyz) => add(`CARTESIAN_POINT('',(${xyz.map(scalar).join(',')}))`)
    const dir = (xyz) => add(`DIRECTION('',(${xyz.map(scalar).join(',')}))`)
    const axis = add(`AXIS2_PLACEMENT_3D('',${pt([0, 0, 0])},${dir([0, 0, 1])},${dir([1, 0, 0])})`),
        surface = add(`PLANE('',${axis})`)
    const coords = [
        [radius, 0, 0],
        [0, radius, 0],
        [-radius, 0, 0],
        [-radius, -radius, 0]
    ]
    for (let i = 1; i <= lineCount - 1; i++) coords.push([-radius + (2 * radius * i) / (lineCount - 1), -radius, 0])
    const points = coords.map(pt),
        vertices = points.map((p) => add(`VERTEX_POINT('',${p})`)),
        raw = []
    for (let i = 0; i < coords.length; i++) {
        const j = (i + 1) % coords.length
        let curve
        if (i === 0 && oneArc) curve = add(`CIRCLE('',${axis},${scalar(radius)})`)
        else if (i === 0 || i === 1) {
            const control = i === 0 ? [radius, radius, 0] : [-radius, radius, 0]
            curve = add(
                `B_SPLINE_CURVE_WITH_KNOTS('',2,(${points[i]},${pt(control)},${points[j]}),.UNSPECIFIED.,.F.,.F.,(3,3),(0.,1.),.UNSPECIFIED.)`
            )
        } else if (i === 3)
            curve = add(`B_SPLINE_CURVE_WITH_KNOTS('',1,(${points[i]},${points[j]}),.UNSPECIFIED.,.F.,.F.,(2,2),(0.,1.),.UNSPECIFIED.)`)
        else {
            const delta = coords[j].map((v, k) => v - coords[i][k]),
                vector = add(`VECTOR('',${dir(delta)},1.)`)
            curve = add(`LINE('',${points[i]},${vector})`)
        }
        raw.push(add(`EDGE_CURVE('',${vertices[i]},${vertices[j]},${curve},.T.)`))
    }
    const ordered = reverseWire ? raw.toReversed() : raw,
        edges = ordered.map((e) => add(`ORIENTED_EDGE('',*,*,${e},.${reverseWire ? 'F' : 'T'}.)`))
    const loop = add(`EDGE_LOOP('',(${edges.join(',')}))`),
        bound = add(`FACE_OUTER_BOUND('',${loop},.T.)`)
    const face = add(`ADVANCED_FACE('',(${bound}),${surface},.${reversed ? 'F' : 'T'}.)`)
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${rows.join('\n')}ENDSEC;END-ISO-10303-21;`, Number(face.slice(1)))
}
