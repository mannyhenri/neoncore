/** How the fix loop's give-up note starts (lib/qa/fix-loop.ts writes it, lib/needs-you.ts lists it). Own module: no import cycle. */
export const QA_STILL_FAILS = 'QA still fails after';
/** How the after-fix hold starts (lib/qa/after-fix.ts writes it, lib/needs-you.ts lists it). */
export const QA_COULD_NOT_RUN = 'QA could not run for the fixed feature';
/** How the hold before testers starts (lib/qa/delivery-gate.ts writes it, lib/needs-you.ts lists it). */
export const NOT_WITH_TESTERS = 'QA could not run, so testers have not got it';
