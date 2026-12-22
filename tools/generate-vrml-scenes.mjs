import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildVrmlScenes } from '../test/helpers/vrml-scenes.mjs'

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const directory = fileURLToPath(new URL('../test/testfiles/vrml-scenes/', import.meta.url))
    await mkdir(directory, { recursive: true })
    for (const [file, scene] of buildVrmlScenes()) {
        await writeFile(path.join(directory, file), scene)
    }
}
