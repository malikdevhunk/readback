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

const GENERIC = new Set(['[ADDRESS]', '[HEX_VALUE]', '[EMAIL]']);

/**
 * How many real values the request part of the prompt hides. The fixed instructions mention
 * placeholders as examples, so only the text from "REQUEST TYPE:" on is counted. A named
 * placeholder counts once, and only when it stands for an address found in the request;
 * generic ones ([ADDRESS], [HEX_VALUE], [EMAIL]) count per use.
 */
export function countRedactions(prompt: string, entities?: Entity[]): number {
  const at = prompt.indexOf('REQUEST TYPE:');
  const tokens = (at >= 0 ? prompt.slice(at) : prompt).match(/\[[A-Z_0-9]+\]/g) ?? [];
  const real = entities && new Set(entities.map((e) => e.placeholder));
  const named = new Set(tokens.filter((t) => !GENERIC.has(t) && (!real || real.has(t))));
  return named.size + tokens.filter((t) => GENERIC.has(t)).length;
}
