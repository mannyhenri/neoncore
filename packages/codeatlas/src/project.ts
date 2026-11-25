/**
 * A repo, read once: its source files (files.ts), their text and content hash, and each file's facts
 * from its language plugin. It is the ProjectView plugins resolve against.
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
}

export async function loadProject(rootIn: string): Promise<Project> {
  const root = fs.realpathSync(rootIn);
  const listing = await listSourceFiles(root);
  const texts = new Map<string, string>();
  const facts = new Map<string, FileFacts>();
  const hashes: Record<string, string> = {};
  for (const file of listing.files) {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    texts.set(file, text);
    hashes[file] = hashText(text);
    const plugin = PLUGINS[languageFor(file)!.id];
    if (!plugin) continue;
    const tree = await parse(file, text);
    try { facts.set(file, plugin.extract(file, tree, text)); } finally { tree.delete(); }
  }
  return {
    root, files: listing.files, isGit: listing.isGit, warnings: listing.warnings, hashes,
    text: (f) => texts.get(f) ?? '',
    facts: (f) => facts.get(f),
  };
}
