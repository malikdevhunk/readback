import type { Entity } from './decode';
import { short } from './format';

/** Remove addresses and long hex from free text the user types, using known placeholders where possible. */
export function redactText(text: string, entities: Entity[]): { text: string; count: number } {
  let count = 0;
  const byAddr = new Map(entities.map((e) => [e.value.toLowerCase(), e.placeholder]));
  let out = text.replace(/0x[0-9a-fA-F]{40}/g, (a) => { count++; return byAddr.get(a.toLowerCase()) ?? '[ADDRESS]'; });
  out = out.replace(/0x[0-9a-fA-F]{16,}/g, () => { count++; return '[HEX_VALUE]'; });
  out = out.replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, () => { count++; return '[EMAIL]'; });
  return { text: out, count };
}

export interface Piece { text: string; entity?: Entity }

/** Turn model output back into displayable pieces: placeholders become the real (short) address or name. */
export function rehydrate(text: string, entities: Entity[]): Piece[] {
  const map = new Map(entities.map((e) => [e.placeholder, e]));
  const parts = text.split(/(\[[A-Z_0-9]+\])/g);
  return parts.filter(Boolean).map((p) => {
    if (p === '[YOUR_WALLET]') return { text: 'your wallet' };
    const e = map.get(p);
    if (!e) return { text: p };
    return { text: e.placeholder === '[YOUR_WALLET]' ? 'your wallet' : e.label ?? short(e.value), entity: e };
  });
}

/**
 * How many real values were replaced. Counts a placeholder only when it
 * stands in for a private address from this request, or for hex, an email,
 * or an unknown address removed from a question. Instruction examples and
 * the words [YOUR_WALLET] do not count unless that address was in the request.
 */
export function countRedactions(prompt: string, entities: Entity[] = []): number {
  const at = prompt.indexOf('FACTS:');
  const body = at >= 0 ? prompt.slice(at) : prompt;
  const found = new Set(body.match(/\[[A-Z][A-Z0-9_]*\]/g) ?? []);
  const privatePh = new Set(entities.filter((e) => !e.label).map((e) => e.placeholder));
  let n = 0;
  for (const p of found) {
    if (privatePh.has(p) || p === '[HEX_VALUE]' || p === '[EMAIL]' || p === '[ADDRESS]') n++;
  }
  return n;
}

export interface LeakScan { ok: boolean; addresses: number; longHex: number; emails: number }

/** The one prompt both paths use. A hit means the model must not be called. */
export function scanPrompt(prompt: string): LeakScan {
  const addresses = prompt.match(/0x[0-9a-fA-F]{40}\b/g)?.length ?? 0;
  const withoutAddr = prompt.replace(/0x[0-9a-fA-F]{40}\b/g, '');
  const longHex = withoutAddr.match(/0x[0-9a-fA-F]{16,}/g)?.length ?? 0;
  const emails = prompt.match(/[\w.+-]+@[\w-]+\.[\w.]+/g)?.length ?? 0;
  return { ok: addresses + longHex + emails === 0, addresses, longHex, emails };
}

export interface BoundaryRow { local: string; model: string; title: string }

/** What stays in the tab, and the placeholder or public name the model sees. */
export function boundary(entities: Entity[]): { rows: BoundaryRow[]; publicNames: string[] } {
  const rows: BoundaryRow[] = [];
  const publicNames: string[] = [];
  for (const e of entities) {
    if (e.label) { if (!publicNames.includes(e.label)) publicNames.push(e.label); }
    else rows.push({ local: short(e.value), model: e.placeholder, title: e.value });
  }
  return { rows, publicNames };
}
