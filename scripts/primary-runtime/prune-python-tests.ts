/** Remove upstream Python test suites from the staged primary runtime. */

import { existsSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import Papa from 'papaparse'
import lock from './lock.json' with { type: 'json' }

function removeTestDirectories(root: string, directory: string): string[] {
  const removed: string[] = []
  for (const entry of readdirSync(join(root, directory), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const path = `${directory}/${entry.name}`
    if (entry.name === 'tests') {
      rmSync(join(root, path), { recursive: true })
      removed.push(path)
    } else {
      removed.push(...removeTestDirectories(root, path))
    }
  }
  return removed
}

/**
 * Prune NumPy/pandas tests and their RECORD rows, preserving testing helpers and native extensions.
 * @param sitePackages - Staged site-packages directory containing the locked wheels.
 * @throws If a locked distribution's RECORD is missing or malformed.
 */
export function prunePrimaryRuntimePythonTests(sitePackages: string): void {
  for (const name of ['numpy', 'pandas'] as const) {
    const record = join(sitePackages, `${name}-${lock.pythonPackages[name]}.dist-info`, 'RECORD')
    const { data, errors } = Papa.parse<string[]>(readFileSync(record, 'utf8'), { delimiter: ',', skipEmptyLines: true })
    if (errors.length > 0 || data.length === 0
      || !data.every((row): row is [string, string, string] => row.length === 3 && Boolean(row[0]))) {
      throw new Error(`primary runtime: invalid wheel RECORD: ${record}`)
    }
    const removed = removeTestDirectories(sitePackages, name)
    if (removed.length === 0) continue
    rewriteRecordRows(record, removed)
  }
  removeUnusedDocxTemplateTree(sitePackages)
}

/**
 * Drop python-docx's unzipped template source `docx/templates/default-docx-template`.
 * Its `[Content_Types].xml` name is reserved by AppX containers, so MakeAppx cannot package a
 * payload that carries it. python-docx only ever opens the zipped `templates/default.docx`
 * shipped beside the tree, so removing the directory keeps every reader call working.
 * @param sitePackages - Staged site-packages directory containing the locked python-docx wheel.
 * @throws If the locked python-docx RECORD is missing or malformed.
 */
export function removeUnusedDocxTemplateTree(sitePackages: string): void {
  // Wheel dist-info directories escape the distribution name's hyphens as underscores.
  const distName = 'python-docx'.replace(/-/gu, '_')
  const distInfo = join(sitePackages, `${distName}-${lock.pythonPackages['python-docx']}.dist-info`)
  if (!existsSync(distInfo)) return
  const record = join(distInfo, 'RECORD')
  if (!existsSync(record)) throw new Error(`primary runtime: missing wheel RECORD: ${record}`)
  const directory = 'docx/templates/default-docx-template'
  if (!existsSync(join(sitePackages, directory))) return
  rewriteRecordRows(record, [directory])
  rmSync(join(sitePackages, directory), { recursive: true })
}

/** Remove every RECORD row that names one of the removed directories and persist the result.
 * @param record - Wheel RECORD file to rewrite in place.
 * @param removedDirectories - Directory paths whose rows leave the RECORD.
 */
function rewriteRecordRows(record: string, removedDirectories: readonly string[]): void {
  const { data, errors } = Papa.parse<string[]>(readFileSync(record, 'utf8'), { delimiter: ',', skipEmptyLines: true })
  if (errors.length > 0 || data.length === 0
    || !data.every((row): row is [string, string, string] => row.length === 3 && Boolean(row[0]))) {
    throw new Error(`primary runtime: invalid wheel RECORD: ${record}`)
  }
  const retained = data.filter(([path]) => !removedDirectories.some(directory => path.startsWith(`${directory}/`)))
  writeFileSync(record, `${Papa.unparse(retained, { newline: '\n' })}\n`)
}
