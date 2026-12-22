import { buildMultiwireBsplineFixture } from './multiwire-bspline-fixture.mjs'
import { buildStepFaceSubsetFixture } from './step-face-subset-fixture.mjs'
/** Composes independently generated public synthetic B-spline faces into one surface model. */
export function buildMultiFaceFixture(count = 4) {
    const records = [],
        faceIds = []
    for (let i = 0; i < count; i++) {
        const source = new TextDecoder().decode(
            buildMultiwireBsplineFixture({
                height: i % 2 ? 1.7 : 0.2,
                holes: [],
                rotate: i % 3 === 1,
                translation: [i * 4.3, (i % 2) * 3.1, 0],
                vInteriorKnot: i % 2 ? 0.4 : null
            })
        )
        const data = source.match(/DATA;([\s\S]*?)ENDSEC;/i)?.[1]
        if (!data) throw Error('missing STEP data')
        const ids = [...data.matchAll(/#(\d+)/g)].map((m) => Number(m[1])),
            offset = i * 100000
        if (Math.max(...ids) >= 100000) throw Error('fixture identifier overflow')
        const face = [...data.matchAll(/#(\d+)=ADVANCED_FACE\(/g)]
        if (face.length !== 1) throw Error('expected one synthetic face')
        faceIds.push(Number(face[0][1]) + offset)
        records.push(data.replace(/#(\d+)/g, (_, id) => `#${Number(id) + offset}`))
    }
    return buildStepFaceSubsetFixture(`ISO-10303-21;HEADER;ENDSEC;DATA;${records.join('\n')}ENDSEC;END-ISO-10303-21;`, faceIds)
}
