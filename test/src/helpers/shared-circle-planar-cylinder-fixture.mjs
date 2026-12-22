import { createPlanarWireFixture } from './planar-wire-fixture.mjs'

/**
 * Builds a planar cap with an internal rounded wire and a shared cylindrical circular edge.
 * @param {number} scale Uniform scale of the synthetic geometry.
 * @returns {Uint8Array} Code-owned STEP surface model.
 */
export function buildSharedCirclePlanarCylinderFixture(scale = 1) {
    const points = [[4, 0, 0], [-1, -0.5, 0], [1, -0.5, 0], [1.5, 0, 0], [0.5, 1, 0], [-0.5, 1, 0], [-1.5, 0, 0]]
        .map((point) => point.map((value) => value * scale))
    const { bytes } = createPlanarWireFixture(points, [[0], [1, 2, 3, 4, 5, 6]], {
        edgeCurves: [
            { type: 'circle', center: [0, 0, 0], radius: 4 * scale },
            null,
            { type: 'circle', center: [scale, 0, 0], radius: 0.5 * scale },
            null,
            { type: 'circle', center: [0, scale, 0], radius: 0.5 * scale },
            null,
            { type: 'circle', center: [-scale, 0, 0], radius: 0.5 * scale }
        ]
    })
    let source = new TextDecoder().decode(bytes)
    const closedEdge = source.match(/#(\d+)=EDGE_CURVE\('',#(\d+),#\2,#(\d+),\.T\.\);/)
    if (!closedEdge) throw new Error('Synthetic closed edge is missing')
    const outerEdgeId = closedEdge[1]
    const circleIds = new Set([...source.matchAll(/#(\d+)=CIRCLE\(/g)].map((match) => match[1]))
    const reversed = []
    source = source.replace(/#(\d+)=EDGE_CURVE\('',#(\d+),#(\d+),#(\d+),\.T\.\);/g, (text, id, start, end, curve) => {
        if (id === outerEdgeId || !circleIds.has(curve)) return text
        reversed.push(id)
        return `#${id}=EDGE_CURVE('',#${end},#${start},#${curve},.F.);`
    })
    for (const id of reversed) {
        source = source.replace(new RegExp(`(ORIENTED_EDGE\\('',\\*,\\*,#${id},)\\.T\\.`), '$1.F.')
    }
    let nextId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const rows = []
    /** Appends one STEP entity and returns its reference. */
    function add(body) {
        const reference = `#${++nextId}`
        rows.push(`${reference}=${body};`)
        return reference
    }
    const top = add(`CARTESIAN_POINT('',(0,0,${2 * scale}))`)
    const axis = add("DIRECTION('',(0,0,1))")
    const xAxis = add("DIRECTION('',(1,0,0))")
    const topFrame = add(`AXIS2_PLACEMENT_3D('',${top},${axis},${xAxis})`)
    const topCircle = add(`CIRCLE('',${topFrame},${4 * scale})`)
    const topPoint = add(`CARTESIAN_POINT('',(${4 * scale},0,${2 * scale}))`)
    const topVertex = add(`VERTEX_POINT('',${topPoint})`)
    const topEdge = add(`EDGE_CURVE('',${topVertex},${topVertex},${topCircle},.T.)`)
    const topOccurrence = add(`ORIENTED_EDGE('',*,*,${topEdge},.F.)`)
    const topWire = add(`EDGE_LOOP('',(${topOccurrence}))`)
    const topBound = add(`FACE_BOUND('',${topWire},.T.)`)
    const origin = add("CARTESIAN_POINT('',(0,0,0))")
    const frame = add(`AXIS2_PLACEMENT_3D('',${origin},${axis},${xAxis})`)
    const cylinder = add(`CYLINDRICAL_SURFACE('',${frame},${4 * scale})`)
    const lowerOccurrence = add(`ORIENTED_EDGE('',*,*,#${outerEdgeId},.F.)`)
    const lowerWire = add(`EDGE_LOOP('',(${lowerOccurrence}))`)
    const lowerBound = add(`FACE_BOUND('',${lowerWire},.T.)`)
    const cylinderFace = add(`ADVANCED_FACE('',(${lowerBound},${topBound}),${cylinder},.T.)`)
    const shell = /(OPEN_SHELL\('',\()#(\d+)(\)\);)/
    if (!shell.test(source)) throw new Error('Synthetic shell is missing')
    source = source.replace(shell, (_, prefix, originalFace, suffix) => `${prefix}#${originalFace},${cylinderFace}${suffix}`)
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${rows.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}
