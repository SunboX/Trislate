import { createPlanarWireFixture } from './planar-wire-fixture.mjs'

/** Adds valid STEP surface fill styles to an independently colored face and optional enclosing shell. */
export function createStyledFace(side, enclosingStyle) {
    const fixture = createPlanarWireFixture(
        [
            [0, 0, 0],
            [4, 0, 0],
            [4, 3, 0],
            [0, 3, 0]
        ],
        [[0, 1, 2, 3]]
    )
    let source = new TextDecoder().decode(fixture.bytes)
    let nextId = Math.max(...[...source.matchAll(/#(\d+)=/g)].map((match) => Number(match[1])))
    const records = []
    /** Appends a style entity with a fresh source identity. */
    const entity = (body) => {
        records.push(`#${++nextId}=${body};`)
        return `#${nextId}`
    }
    /** Creates a complete surface style assignment accepted by the STEP style resolver. */
    const style = (target, rgb) => {
        const color = entity(`COLOUR_RGB('',${rgb.join(',')})`)
        const fill = entity(`FILL_AREA_STYLE_COLOUR('',${color})`)
        const area = entity(`FILL_AREA_STYLE('',(${fill}))`)
        const surface = entity(`SURFACE_STYLE_FILL_AREA(${area})`)
        const sides = entity(`SURFACE_SIDE_STYLE('',(${surface}))`)
        const usage = entity(`SURFACE_STYLE_USAGE(.${side}.,${sides})`)
        const assignment = entity(`PRESENTATION_STYLE_ASSIGNMENT((${usage}))`)
        entity(`STYLED_ITEM('',(${assignment}),#${target})`)
    }
    style(fixture.faceId, [0.25, 0.5, 0.75])
    if (enclosingStyle) {
        const shellId = Number(/#(\d+)=(?:OPEN|CLOSED)_SHELL\(/.exec(source)[1])
        style(shellId, [0.8, 0.6, 0.2])
    }
    source = source.replace('ENDSEC;\nEND-ISO-10303-21;', `${records.join('\n')}\nENDSEC;\nEND-ISO-10303-21;`)
    return new TextEncoder().encode(source)
}

