/**
 * A repo, read once: its source files (files.ts), their text and content hash, and each file's facts
 * from its language plugin. It is the ProjectView plugins resolve against. With `reuse`, a file whose
 * content hash is unchanged takes its facts from there instead of being parsed again; `parsed` lists
 * the files that were actually parsed.
 */
import fs from 'node:fs';
import path from 'node:path';
import { hashText, listSourceFiles } from './files.ts';
import { languageFor } from './languages.ts';
import { parse } from './parser.ts';
import type { FileFacts, ProjectView } from './plugin.ts';
import { PLUGINS } from './plugins/index.ts';

export interface Project extends ProjectView {
  isGit: boolean;
  warnings: string[];
  hashes: Record<string, string>;
  parsed: string[];
}

/** Facts kept from an earlier read of a file, keyed by its content hash. */
export type ReuseFacts = (file: string, hash: string) => FileFacts | undefined;

export async function loadProject(rootIn: string, reuse?: ReuseFacts): Promise<Project> {
  const root = fs.realpathSync(rootIn);
  const listing = await listSourceFiles(root);
  const texts = new Map<string, string>();
  const facts = new Map<string, FileFacts>();
  const hashes: Record<string, string> = {};
  const parsed: string[] = [];
  for (const file of listing.files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    texts.set(file, text);
    hashes[file] = hashText(text);
    const plugin = PLUGINS[languageFor(file)!.id];
    if (!plugin) continue;
    const kept = reuse?.(file, hashes[file]);
    if (kept) { facts.set(file, kept); continue; }
    parsed.push(file);
    const tree = await parse(file, text);
    try { facts.set(file, plugin.extract(file, tree, text)); } finally { tree.delete(); }
  }
  return {
    root, files: listing.files, isGit: listing.isGit, warnings: listing.warnings, hashes, parsed,
    text: (f) => texts.get(f) ?? '',
    facts: (f) => facts.get(f),
  };
}
