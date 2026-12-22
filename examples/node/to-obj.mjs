// node examples/node/to-obj.mjs test/testfiles/step-scenes/gear.step > gear.obj
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'
import { pipeline } from 'node:stream/promises'

// Use the installed package in your own project and the prebuilt bundle in a source checkout.
let entry
try {
    entry = import.meta.resolve('trislate')
} catch (error) {
    if (error.code !== 'ERR_MODULE_NOT_FOUND') {
        throw error
    }
    entry = new URL('../../dist/src/index.mjs', import.meta.url)
}
const { ReadFile } = await import(entry)

/**
 * Stream placed vertices and indexed triangles as one Wavefront OBJ object per mesh.
 * @param {{attributes: {position: {array: number[]}}, index: {array: number[]}}[]} meshes Imported meshes in output order.
 * @yields {string} A complete object, vertex or face record, including the newline.
 * @returns {Generator<string, void, unknown>} Geometry records without materials or normals.
 */
function* objRecords(meshes) {
    // OBJ counts vertices from 1 across the whole file. Trislate starts each mesh at 0.
    let first = 1
    for (const [index, mesh] of meshes.entries()) {
        const positions = mesh.attributes.position.array
        const indices = mesh.index.array
        yield `o mesh_${index + 1}\n`
        for (let i = 0; i < positions.length; i += 3) {
            yield `v ${positions[i]} ${positions[i + 1]} ${positions[i + 2]}\n`
        }
        for (let i = 0; i < indices.length; i += 3) {
            yield `f ${first + indices[i]} ${first + indices[i + 1]} ${first + indices[i + 2]}\n`
        }
        first += positions.length / 3
    }
}

try {
    const path = process.argv[2]
    if (!path || process.argv.length !== 3) {
        throw new Error('Usage: node to-obj.mjs <model> > model.obj')
    }
    const format = extname(path).slice(1)
    const model = await ReadFile(format, await readFile(path), { fileName: basename(path) })
    if (!model.success || !model.meshes.some((mesh) => mesh.index.array.length)) {
        throw new Error(model.error ?? 'No triangles to export')
    }
    await pipeline(objRecords(model.meshes), process.stdout)
} catch (error) {
    console.error(error.message)
    process.exitCode = 1
}
