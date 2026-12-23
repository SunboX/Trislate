import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { MeshShapeTolerances } from '../../../src/mesh/sampler/wires/shape-tolerances.mjs'
import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { parseStep } from '../../../src/step/parser.mjs'
import { buildMeshingSettings } from './meshing-settings.mjs'

/**
 * Transfers the faces of a generated file to the state in which the samplers receive them.
 * @param {Uint8Array} bytes STEP file with one product.
 * @param {object|null} [parameters=null] Import settings.
 * @returns {{face: object, surface: object, settings: object}[]} Faces with their surfaces and meshing settings in document units.
 */
export function transferFaces(bytes, parameters = null) {
    const linked = StepEntityLinker.link(parseStep(new TextDecoder().decode(bytes)))
    const [root] = SemanticDocumentBuilder.build(linked).roots
    const { faces } = PlanarTopology.build(linked, root.representation)
    const settings = buildMeshingSettings(faces, parameters)
    return faces.map((face) => ({
        face,
        surface: AnalyticGeometry.describeSurface(face.surface.entity),
        settings: { ...settings, faceChordTolerance: MeshShapeTolerances.resolveFaceDeflection(face, settings) }
    }))
}
