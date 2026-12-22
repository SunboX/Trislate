import { buildMultiwireBsplineFixture } from './multiwire-bspline-fixture.mjs'
import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'
/** Builds separate B-spline faces whose consecutive corners share a STEP vertex. */
export function buildSharedVertexFixture(count = 4) {
    const records = [],
        faceIds = []
    let previousVertex = null
    for (let i = 0; i < count; i++) {
        const source = new TextDecoder().decode(
            buildMultiwireBsplineFixture({
                height: i % 2 ? 1.7 : 0.2,
                holes: [],
                reversed: i % 2 === 1,
                translation: [i * 12, i * 8, 0],
                vInteriorKnot: i % 2 ? 0.4 : null
            })
        )
        const data = source.match(/DATA;([\s\S]*?)ENDSEC;/i)?.[1]
        if (!data) throw Error('missing STEP data')
        const ids = [...data.matchAll(/#(\d+)/g)].map((m) => Number(m[1])),
            offset = i * 100000
        if (Math.max(...ids) >= 100000) throw Error('fixture identifier overflow')
        const faces = [...data.matchAll(/#(\d+)=ADVANCED_FACE\(/g)],
            vertices = [...data.matchAll(/#(\d+)=VERTEX_POINT\(/g)]
        if (faces.length !== 1 || vertices.length < 4) throw Error('expected one synthetic bounded face')
        faceIds.push(Number(faces[0][1]) + offset)
        const firstVertex = Number(vertices[0][1]) + offset,
            thirdVertex = Number(vertices[2][1]) + offset
        let scoped = data.replace(/#(\d+)/g, (_, id) => `#${Number(id) + offset}`)
        if (previousVertex !== null)
            scoped = scoped.replace(/EDGE_CURVE\([^;]+;/g, (record) =>
                record.replace(new RegExp(`#${firstVertex}(?!\\d)`, 'g'), `#${previousVertex}`)
            )
        records.push(scoped)
        previousVertex = thirdVertex
    }
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${records.join('\n')}ENDSEC;END-ISO-10303-21;`, faceIds)
}
