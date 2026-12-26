// The release includes an offline inventory reconciler. There is deliberately no cloud SDK,
// command execution or mutation capability in this module.
import { readFileSync } from 'node:fs';
const id = value => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,255}$/.test(value);
export function reconcile(manifest, pages, now = Date.now()) {
  const {provider, project, owner, batch, expiresAt, resources, maximumCostCents, currency} = manifest;
  if (!['gcp','vultr'].includes(provider) || ![project, owner, batch].every(id) ||
      !Number.isSafeInteger(maximumCostCents) || maximumCostCents < 1 ||
      !/^[A-Z]{3}$/.test(currency ?? '') || !Number.isFinite(Date.parse(expiresAt)) ||
      !Array.isArray(resources) || !resources.length || !resources.every(id) ||
      new Set(resources).size !== resources.length || !Array.isArray(pages) || !pages.length)
    throw Error('Invalid manifest or incomplete inventory');
  const expected = new Set(resources);
  const residual = new Set(), untracked = new Set(), collisions = new Set(), seen = new Set();
  for (const [i,page] of pages.entries()) {
    if (page.provider !== provider || page.project !== project || !Array.isArray(page.resources) ||
        (i === 0 ? page.cursor !== null : !id(page.cursor) || seen.has(page.cursor) || page.cursor !== pages[i - 1].next) ||
        (i === pages.length - 1 && page.next !== null))
      throw Error('Incomplete inventory or wrong project');
    seen.add(page.cursor);
    for (const r of page.resources) {
      if (![r.id,r.batch,r.owner].every(id)) throw Error('Invalid inventory');
      if (r.owner === owner && r.batch === batch) {
        (expected.has(r.id) ? residual : untracked).add(r.id);
      } else if (expected.has(r.id)) collisions.add(r.id);
    }
  }
  return {provider, project, owner, batch, expired: now >= Date.parse(expiresAt), maximumCostCents, currency,
    residual: [...residual], untracked: [...untracked], collisions: [...collisions],
    clear: !(residual.size || untracked.size || collisions.size)};
}

export function preview(provider, args) {
  const [op,...rest] = args;
  if (!['up','down','status'].includes(op)) throw Error('Expected up, down or status');
  const opts = new Map();
  for(let i=0;i<rest.length;i++) {
    const key=rest[i];
    if (opts.has(key)) throw Error('Duplicate flag');
    if (key === '--dry-run') { opts.set(key,true); continue; }
    if (!['--project','--batch','--count','--inventory'].includes(key) || !rest[i+1] || rest[i+1].startsWith('-'))
      throw Error('Only offline previews are available. Confirmations and unknown flags are rejected.');
    opts.set(key,rest[++i]);
  }
  const project = opts.get('--project'), batch = opts.get('--batch');
  if (!id(project) || !id(batch)) throw Error('Supply explicit --project and --batch');
  const plan = {provider, project, batch, op, offline:true, mutations:0};
  if(op==='up') {
    const count = Number(opts.get('--count') ?? 1);
    if(!Number.isInteger(count) || count < 1 || count > 100 || opts.has('--inventory'))
      throw Error('Invalid preview flags');
    return {...plan,count};
  }
  if(opts.has('--count') || !opts.has('--inventory')) throw Error('Supply a full inventory snapshot');
  const {manifest,pages}=JSON.parse(readFileSync(opts.get('--inventory'),'utf8'));
  if(manifest.project!==project || manifest.batch!==batch || manifest.provider!==provider)
    throw Error('Manifest mismatch');
  return {...plan,inventory:reconcile(manifest,pages)};
}
export function runPreview(provider) {
  try {
    const plan = preview(provider,process.argv.slice(2));
    console.log(JSON.stringify(plan,null,2));
    if (plan.inventory && !plan.inventory.clear) process.exitCode = 1;
  } catch {
    console.error('Cloud mutations are suspended. Use an offline preview from docs/OPERATIONS.md.');
    process.exitCode = 2;
  }
}
