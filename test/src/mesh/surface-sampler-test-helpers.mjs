import { StepEntityLinker } from '../../../src/step/linker.mjs'
import { PlanarTopology } from '../../../src/brep/topology/index.mjs'
import { StepMeshBuilder } from '../../../src/mesh/mesh-builder.mjs'
import { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
import { SemanticDocumentBuilder } from '../../../src/assembly/semantic-builder/core.mjs'
import { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
import { buildMeshingSettings } from '../helpers/meshing-settings.mjs'
import assert from 'node:assert/strict'

import { loadFixtureBytes } from '../helpers/fixture-loader.mjs'
import { parseStep } from '../../../src/step/parser.mjs'


/**
 * Loads, links, and semantically resolves one STEP fixture.
 *
 * @param {string} relativePath Fixture path relative to the repository root.
 * @returns {Promise<{linked: object, semantic: object}>} Linked STEP and semantic documents.
 */
export async function loadSemanticFixture(relativePath) {
    const bytes = await loadFixtureBytes(relativePath)
    const source = new TextDecoder().decode(bytes)
    const linked = StepEntityLinker.link(parseStep(source))
    const semantic = SemanticDocumentBuilder.build(linked)
    return { linked, semantic }
}

/**
 * Resolves the supported topology faces for one named part.
 *
 * @param {object} linked Linked STEP document.
 * @param {object} semantic Semantic document.
 * @param {string} partName Part name as exposed by the semantic builder.
 * @returns {{faces: object[], settings: object}} Supported faces plus meshing settings.
 */
export function getPartFaces(linked, semantic, partName) {
    const node = [...semantic.nodes.values()].find((candidate) => candidate.name === partName && candidate.kind === 'part')
    assert.ok(node, `Missing part node ${partName}`)
    const topology = PlanarTopology.build(linked, node.representation)
    const allFaces = []
    for (const candidate of semantic.nodes.values()) {
        if (candidate.kind !== 'part' || !candidate.representation) {
            continue
        }

        allFaces.push(...PlanarTopology.build(linked, candidate.representation).faces)
    }
    return {
        faces: topology.faces,
        settings: buildMeshingSettings(allFaces, null, semantic.units.length)
    }
}

/**
 * Prepares one part through the public importer's placed shape and shared-owner settings.
 *
 * A single box around all parts cannot recover the meshing budget of each independent shape. Capture
 * the normal mesh jobs without tessellating them when a test needs that reference sampling context.
 * @param {object} linked Linked STEP document.
 * @param {object} semantic Semantic document.
 * @param {string} partName Public mesh name.
 * @returns {Promise<{faces: object[], settings: object}>} Prepared faces and effective settings.
 */
export async function getPreparedPartFaces(linked, semantic, partName) {
    let selectedJob = null
    await StepMeshBuilder.buildAsync(linked, semantic, null, {
        parallelMesh: {
            /** Captures the prepared job while omitting mesh execution. */
            async runMeshJobs(jobs) {
                selectedJob = jobs.find((job) => job.options.name === partName)
                return jobs.map((job) => ({ ...job, mesh: null }))
            }
        }
    })
    assert.ok(selectedJob, `Missing prepared mesh ${partName}`)
    return {
        faces: selectedJob.faces,
        settings: {
            ...selectedJob.options.meshingSettings,
            supportTransform: selectedJob.options.matrix,
            workingSurfaceTransform:
                selectedJob.options.meshingSettings.triangulationWorkingLocation ??
                selectedJob.options.meshingSettings.occurrenceWorkingSurfaceTransform
        }
    }
}

/**
 * Resolves the supported topology faces for the first semantic root representation.
 *
 * @param {object} linked Linked STEP document.
 * @param {object} semantic Semantic document.
 * @returns {{faces: object[], settings: object}} Supported faces plus meshing settings.
 */
export function getRootFaces(linked, semantic) {
    const root = semantic.roots[0]
    assert.ok(root?.representation, 'Missing root representation')
    const topology = PlanarTopology.build(linked, root.representation)
    return {
        faces: topology.faces,
        settings: buildMeshingSettings(topology.faces, null, semantic.units.length)
    }
}

/**
 * Counts unique 3D sample positions with a stable tolerance.
 *
 * @param {number[][]} positions Sampled positions.
 * @returns {number} Number of unique positions.
 */
export function countUniquePositions(positions) {
    return new Set(positions.map((position) => position.map((value) => value.toFixed(9)).join(','))).size
}

/**
 * Computes the XYZ span of one sampled face.
 *
 * @param {{positions: number[][]}} sample Sampled face geometry.
 * @returns {number[]} Axis-aligned bounds size rounded for stable assertions.
 */
export function getSampleBoundsSize(sample) {
    const min = [Infinity, Infinity, Infinity]
    const max = [-Infinity, -Infinity, -Infinity]

    for (const position of sample.positions ?? []) {
        min[0] = Math.min(min[0], position[0])
        min[1] = Math.min(min[1], position[1])
        min[2] = Math.min(min[2], position[2])
        max[0] = Math.max(max[0], position[0])
        max[1] = Math.max(max[1], position[1])
        max[2] = Math.max(max[2], position[2])
    }

    return max.map((value, axis) => Number((value - min[axis]).toFixed(6)))
}

/**
 * Returns the oriented plane normal for one supported planar face.
 *
 * @param {object} face Supported topology face.
 * @returns {number[]} Oriented face normal.
 */
function getOrientedFaceNormal(face) {
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    assert.ok(surface && surface.type === 'plane', `Face #${face.id} should resolve to a plane`)
    return face.sameSense ? surface.zAxis : surface.zAxis.map((value) => -value)
}

/**
 * Computes triangle winding statistics against the oriented face normal.
 *
 * @param {object} face Supported topology face.
 * @param {object} settings Meshing settings for the parent part.
 * @returns {{aligned: number, reversed: number, degenerate: number}} Triangle winding counts.
 */
export function getTriangleAlignment(face, settings) {
    const sample = SurfaceSampler.sample(face, settings)
    const referenceNormal = getOrientedFaceNormal(face)
    let aligned = 0
    let reversed = 0
    let degenerate = 0

    for (let index = 0; index < sample.indices.length; index += 3) {
        const first = sample.positions[sample.indices[index]]
        const second = sample.positions[sample.indices[index + 1]]
        const third = sample.positions[sample.indices[index + 2]]
        const edgeA = [second[0] - first[0], second[1] - first[1], second[2] - first[2]]
        const edgeB = [third[0] - first[0], third[1] - first[1], third[2] - first[2]]
        const normal = [
            edgeA[1] * edgeB[2] - edgeA[2] * edgeB[1],
            edgeA[2] * edgeB[0] - edgeA[0] * edgeB[2],
            edgeA[0] * edgeB[1] - edgeA[1] * edgeB[0]
        ]
        const dot = normal[0] * referenceNormal[0] + normal[1] * referenceNormal[1] + normal[2] * referenceNormal[2]

        if (dot > 1e-9) {
            aligned += 1
        } else if (dot < -1e-9) {
            reversed += 1
        } else {
            degenerate += 1
        }
    }

    return { aligned, reversed, degenerate }
}

/**
 * Groups one toroidal face sample by its normalized V rows in surface UV space.
 *
 * @param {object} face Supported topology face.
 * @param {object} settings Meshing settings for the parent part.
 * @returns {number[]} Vertex counts per normalized toroidal V row.
 */
export function getToroidalRowCounts(face, settings) {
    const surface = AnalyticGeometry.describeSurface(face.surface.entity)
    assert.ok(surface && surface.type === 'torus', `Face #${face.id} should resolve to a torus`)

    const sample = SurfaceSampler.sample(face, settings)
    const rowCounts = new Map()
    for (const position of sample.positions) {
        const uv = AnalyticGeometry.projectToSurface(surface, position)
        let normalizedV = uv[1] % (Math.PI * 2)
        if (normalizedV < 0) {
            normalizedV += Math.PI * 2
        }
        if (Math.abs(normalizedV - Math.PI * 2) < 1e-6) {
            normalizedV = 0
        }
        const key = normalizedV.toFixed(6)
        rowCounts.set(key, (rowCounts.get(key) ?? 0) + 1)
    }

    return [...rowCounts.entries()].sort((left, right) => Number(left[0]) - Number(right[0])).map((entry) => entry[1])
}

/**
 * Returns the sign of the strongest off-axis Z excursion for each sampled row.
 *
 * The baseline bolt half-cylinder faces keep both circular rails on the same side
 * of the cylinder. When the sampler picks opposite semicircle sweeps, the two
 * rows land on opposite Z signs and the face twists through the axis.
 *
 * @param {object} face Supported topology face.
 * @param {object} settings Meshing settings for the parent part.
 * @returns {number[]} Row signs in sampling order.
 */
export function getBoltBandRowSigns(face, settings) {
    const sample = SurfaceSampler.sample(face, settings)
    const half = sample.positions.length / 2
    const rows = [sample.positions.slice(0, half), sample.positions.slice(half)]

    return rows.map((row) => {
        let strongest = 0
        for (const position of row) {
            if (Math.abs(position[2]) > Math.abs(strongest)) {
                strongest = position[2]
            }
        }
        return Math.sign(strongest)
    })
}
export { SurfaceSampler } from '../../../src/mesh/sampler/core.mjs'
export { AnalyticGeometry } from '../../../src/brep/surfaces/analytic/core.mjs'
export { PlanarTopology } from '../../../src/brep/topology/index.mjs'
