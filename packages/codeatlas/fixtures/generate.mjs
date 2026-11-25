#!/usr/bin/env node
/**
 * CODEATLAS PRACTICE REPOS — `node packages/codeatlas/fixtures/generate.mjs <outDir>`
 *
 * Writes two small git repos, <outDir>/ts and <outDir>/py, commit by commit, with fixed authors and
 * dates, so they come out byte-for-byte the same (same commit shas) on every run and every machine.
 * Each one has the same problems planted on purpose (fixtures/README.md lists them and the exact
 * symbols and edges a correct map has):
 *   · a dependency cycle            orders ↔ customers
 *   · a hotspot                     engine: the most branchy file, in 21 of the commits
 *   · hidden coupling               pricing + invoice-template: always change together, never import each other
 *   · a single-author file          legacy-export: only Bob ever touched it
 *   · an unresolvable call          dispatch(): table[name]()
 *   · external calls                console.log / Math.min / print / len … (outside the repo: no edge)
 *
 * Every later commit only rewrites a file's first line ("revision N"), so the code — and therefore the
 * expected map — is the same at every revision; only the history differs.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ALICE = { name: 'Alice Fixture', email: 'alice@fixtures.codeatlas.test' };
const BOB = { name: 'Bob Fixture', email: 'bob@fixtures.codeatlas.test' };
const START = Date.parse('2026-01-05T09:00:00Z');

// ── the TypeScript / JavaScript repo ───────────────────────────────────────────────────────────
const TS = {
  comment: '//',
  roles: { hotspot: 'src/engine.ts', pair: ['src/pricing.ts', 'src/invoice-template.ts'], lonely: 'src/legacy-export.ts' },
  files: {
    'src/index.ts': `import { runEngine } from './engine';
import { placeOrder } from './orders';
import { priceFor } from './pricing';
import { renderInvoice } from './invoice-template';
import { log } from './logger';

export function main(): void {
  const total = priceFor(3);
  placeOrder('c1', total);
  log(renderInvoice(total));
  runEngine(total);
}
`,
    'src/engine.ts': `import { clamp } from './util/math';

export function runEngine(input: number): string {
  let state = 'idle';
  if (input < 0) state = 'invalid';
  else if (input === 0) state = 'empty';
  else if (input < 10) state = 'small';
  else if (input < 100) state = 'medium';
  else state = 'large';
  for (let i = 0; i < clamp(input, 0, 3); i++) {
    if (i % 2 === 0 && state !== 'invalid') state += '+';
    else if (i % 3 === 0 || state === 'empty') state += '-';
  }
  switch (state) {
    case 'small': return 'S';
    case 'medium': return 'M';
    default: return state;
  }
}
`,
    'src/orders.ts': `import { findCustomer } from './customers';
import { log } from './logger';

export function placeOrder(customerId: string, total: number): boolean {
  const found = findCustomer(customerId);
  log('order ' + total);
  return found !== null;
}

export function ordersFor(customerId: string): number {
  return customerId.length;
}
`,
    'src/customers.ts': `import { ordersFor } from './orders';

export function findCustomer(id: string): string | null {
  return id ? id : null;
}

export function customerScore(id: string): number {
  return ordersFor(id) * 2;
}
`,
    'src/pricing.ts': `import { clamp } from './util/math';

export const BASE_PRICE = 10;

export function priceFor(qty: number): number {
  return clamp(qty, 1, 99) * BASE_PRICE;
}
`,
    'src/invoice-template.ts': `import { padLeft } from './util/strings';

export function renderInvoice(total: number): string {
  return padLeft(String(total), 8);
}
`,
    'src/util/math.ts': `export function clamp(n: number, lo: number, hi: number): number {
  return Math.min(Math.max(n, lo), hi);
}
`,
    'src/util/strings.ts': `export function padLeft(s: string, width: number): string {
  return s.padStart(width, ' ');
}
`,
    'src/logger.ts': `export function log(message: string): void {
  console.log(message);
}
`,
    'src/config.ts': `export const DEFAULT_REGION = 'eu';

export function region(): string {
  return DEFAULT_REGION;
}
`,
    'src/report.ts': `import { region } from './config';

export class Report {
  title(): string {
    return 'report';
  }
}

export class RegionalReport extends Report {
  title(): string {
    return super.title() + ' ' + region();
  }
}
`,
    'src/dynamic.ts': `export function dispatch(name: string, table: Record<string, () => void>): void {
  table[name]();
}
`,
    'src/legacy.js': `export function legacyTotal(items) {
  return items.length;
}
`,
    'src/legacy-export.ts': `import { legacyTotal } from './legacy.js';

export function exportLegacy(items: string[]): number {
  return legacyTotal(items);
}
`,
  },
};

// ── the Python repo ────────────────────────────────────────────────────────────────────────────
const PY = {
  comment: '#',
  roles: { hotspot: 'pkg/engine.py', pair: ['pkg/pricing.py', 'pkg/invoice_template.py'], lonely: 'pkg/legacy_export.py' },
  files: {
    'main.py': `from pkg.engine import run_engine
from pkg.orders import place_order
from pkg.pricing import price_for
from pkg.invoice_template import render_invoice
from pkg.logger import log


def main():
    total = price_for(3)
    place_order("c1", total)
    log(render_invoice(total))
    run_engine(total)
`,
    'pkg/__init__.py': '',
    'pkg/engine.py': `from pkg.util_math import clamp


def run_engine(value):
    state = "idle"
    if value < 0:
        state = "invalid"
    elif value == 0:
        state = "empty"
    elif value < 10:
        state = "small"
    elif value < 100:
        state = "medium"
    else:
        state = "large"
    for i in range(clamp(value, 0, 3)):
        if i % 2 == 0 and state != "invalid":
            state += "+"
        elif i % 3 == 0 or state == "empty":
            state += "-"
    return state
`,
    'pkg/orders.py': `from pkg import customers
from pkg.logger import log


def place_order(customer_id, total):
    found = customers.find_customer(customer_id)
    log("order %s" % total)
    return found is not None


def orders_for(customer_id):
    return len(customer_id)
`,
    'pkg/customers.py': `from pkg import orders


def find_customer(customer_id):
    return customer_id or None


def customer_score(customer_id):
    return orders.orders_for(customer_id) * 2
`,
    'pkg/pricing.py': `from pkg.util_math import clamp

BASE_PRICE = 10


def price_for(qty):
    return clamp(qty, 1, 99) * BASE_PRICE
`,
    'pkg/invoice_template.py': `from pkg.util_strings import pad_left


def render_invoice(total):
    return pad_left(str(total), 8)
`,
    'pkg/util_math.py': `def clamp(n, lo, hi):
    return min(max(n, lo), hi)
`,
    'pkg/util_strings.py': `def pad_left(s, width):
    return s.rjust(width)
`,
    'pkg/logger.py': `def log(message):
    print(message)
`,
    'pkg/config.py': `DEFAULT_REGION = "eu"


def region():
    return DEFAULT_REGION
`,
    'pkg/report.py': `from pkg.config import region


class Report:
    def title(self):
        return "report"


class RegionalReport(Report):
    def title(self):
        return Report.title(self) + " " + region()
`,
    'pkg/dynamic.py': `def dispatch(name, table):
    table[name]()
`,
    'pkg/legacy.py': `def legacy_total(items):
    return len(items)
`,
    'pkg/legacy_export.py': `from pkg.legacy import legacy_total


def export_legacy(items):
    return legacy_total(items)
`,
  },
};

/**
 * The history, the same for both repos (roles name the planted files):
 *   1        Alice adds every file except the lonely one
 *   2–21     the hotspot changes 20 times, Alice and Bob in turn
 *   22–27    the coupled pair changes together 6 times, Alice and Bob in turn
 *   28–29    Bob adds, then edits, the lonely file
 *   30…      Bob edits every other file once (so only the lonely file has a single author)
 */
function history(spec) {
  const { hotspot, pair, lonely } = spec.roles;
  const files = Object.keys(spec.files);
  const steps = [{ author: ALICE, message: 'Initial version', touch: files.filter((f) => f !== lonely) }];
  for (let i = 0; i < 20; i++) steps.push({ author: i % 2 ? BOB : ALICE, message: `Tune the engine (${i + 1})`, touch: [hotspot] });
  for (let i = 0; i < 6; i++) steps.push({ author: i % 2 ? BOB : ALICE, message: `Update prices and the invoice together (${i + 1})`, touch: [...pair] });
  steps.push({ author: BOB, message: 'Add the legacy export', touch: [lonely] });
  steps.push({ author: BOB, message: 'Fix the legacy export', touch: [lonely] });
  for (const f of files) if (f !== hotspot && f !== lonely && !pair.includes(f)) steps.push({ author: BOB, message: `Review ${f}`, touch: [f] });
  return steps;
}

function git(cwd, args, input) {
  return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.autocrlf=false', ...args], {
    cwd, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  });
}

/** One `git fast-import` stream per repo: the whole history in a single git call, then a checkout. */
function build(dir, spec) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Error(`refusing to overwrite ${dir}: it is not empty`);
  fs.mkdirSync(dir, { recursive: true });
  git(dir, ['-c', 'init.defaultBranch=main', 'init', '-q']);
  const revision = {};
  const chunks = [];
  const data = (text) => { chunks.push(`data ${Buffer.byteLength(text)}\n`, text, '\n'); };
  history(spec).forEach((step, n) => {
    const when = `${Math.floor((START + n * 3_600_000) / 1000)} +0000`;
    const who = `${step.author.name} <${step.author.email}> ${when}`;
    chunks.push('commit refs/heads/main\n', `mark :${n + 1}\n`, `author ${who}\n`, `committer ${who}\n`);
    data(step.message);
    if (n > 0) chunks.push(`from :${n}\n`);
    for (const f of step.touch) {
      revision[f] = (revision[f] ?? -1) + 1;
      chunks.push(`M 100644 inline ${f}\n`);
      data(`${spec.comment} revision ${revision[f]}\n${spec.files[f]}`);
    }
  });
  git(dir, ['fast-import', '--quiet', '--done'], chunks.join('') + 'done\n');
  git(dir, ['checkout', '-q', '-f', 'main']);
}

const out = process.argv[2];
if (!out) {
  console.error('usage: node packages/codeatlas/fixtures/generate.mjs <outDir>');
  process.exit(2);
}
build(path.resolve(out, 'ts'), TS);
build(path.resolve(out, 'py'), PY);
