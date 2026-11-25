/** The language plugins, by language id. */
import type { LanguageId } from '../languages.ts';
import type { LanguagePlugin } from '../plugin.ts';
import { pythonPlugin } from './python.ts';
import { typescriptPlugin } from './typescript.ts';

export const PLUGINS: Partial<Record<LanguageId, LanguagePlugin>> = { ts: typescriptPlugin, py: pythonPlugin };
