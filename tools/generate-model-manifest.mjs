import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { ModelCorpus } from './lib/model-corpus.mjs'

/**
 * Writes `test/testfiles/models-manifest.json`, the model list that parity digests, reference audits
 * and browser benchmarks read. Regenerate it after adding or removing a fixture model.
 *
 * @returns {Promise<void>} Resolves when the manifest has been written.
 */
async function main() {
    const manifest = await ModelCorpus.collect()
    await writeFile(path.join(ModelCorpus.testfilesDirectory, 'models-manifest.json'), `${JSON.stringify(manifest, null, 4)}\n`, 'utf8')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    await main()
}
