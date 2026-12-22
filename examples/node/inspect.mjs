// node examples/node/inspect.mjs test/testfiles/step-scenes/gear-array.step
import { readFile } from 'node:fs/promises'
import { basename, extname } from 'node:path'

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

try {
    const path = process.argv[2]
    if (!path || process.argv.length !== 3) {
        throw new Error('Usage: node inspect.mjs <model>')
    }
    const format = extname(path).slice(1)
    const model = await ReadFile(format, await readFile(path), { fileName: basename(path) })
    if (!model.success) {
        throw new Error(model.error ?? 'Unsupported format or invalid model')
    }

    let vertices = 0
    let triangles = 0
    let faces = 0
    for (const mesh of model.meshes) {
        vertices += mesh.attributes.position.array.length / 3
        triangles += mesh.index.array.length / 3
        faces += mesh.brep_faces.length
    }
    console.log(`Meshes     ${model.meshes.length}`)
    console.log(`Vertices   ${vertices}`)
    console.log(`Triangles  ${triangles}`)
    console.log(`CAD faces  ${faces}`)
    console.log('\nAssembly')

    // Visit children in file order. Each node references the flat mesh list by zero-based index.
    const stack = [{ node: model.root, depth: 0 }]
    while (stack.length) {
        const { node, depth } = stack.pop()
        const indent = '  '.repeat(depth)
        const name = node.name || (depth === 0 ? basename(path) : 'Unnamed part')
        console.log(indent + name.replace(/[\x00-\x1f\x7f-\x9f]/g, ' '))
        for (const index of node.meshes) {
            const mesh = model.meshes[index]
            console.log(`${indent}  Mesh ${index + 1} · ${mesh.index.array.length / 3} triangles`)
        }
        for (let i = node.children.length - 1; i >= 0; i--) {
            stack.push({ node: node.children[i], depth: depth + 1 })
        }
    }
} catch (error) {
    console.error(error.message)
    process.exitCode = 1
}
