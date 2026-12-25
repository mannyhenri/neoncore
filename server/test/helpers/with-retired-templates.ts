/**
 * Import AFTER ./isolated-db.ts in a test that drives one of the retired templates: they are seeded
 * into that test's own database (./retired-templates.ts says why they are still needed).
 */
import { seedRetiredTemplates } from './retired-templates.ts';

seedRetiredTemplates();
