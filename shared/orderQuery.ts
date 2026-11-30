/**
 * Traduce lo que se escribe en el buscador de facturadas a un dominio de Odoo.
 * Todos los términos deben cumplirse; cada término puede estar en varios campos.
 * SO/PO/OT con número se buscan solo donde corresponde (mismos prefijos que services/orderSearch.ts).
 */
export const MAX_ORDER_QUERY = 100;
const MAX_TERMS = 6;
const REFERENCE = /\b(ot|po|so|ov|s)[\s/#:.-]*(\d+)/gi;
const TEXT_FIELDS = ['name', 'client_order_ref', 'origin', 'partner_id.name', 'order_line.name', 'note'];

type Leaf = [string, string, string];

const anyOf = (leaves: Leaf[]): Array<Leaf | '|'> => [...Array<'|'>(leaves.length - 1).fill('|'), ...leaves];

export function buildOrderSearchDomain(query: string): Array<Leaf | '|'> {
  const groups: Leaf[][] = [];
  const rest = query.slice(0, MAX_ORDER_QUERY).replace(REFERENCE, (_, prefix: string, raw: string) => {
    const digits = raw.replace(/^0+(?=\d)/, '');
    const kind = prefix.toLowerCase();
    if (kind === 'po') groups.push([['client_order_ref', 'ilike', digits], ['origin', 'ilike', digits]]);
    else if (kind === 'ot') groups.push([['order_line.name', '=ilike', `%OT%${digits}%`], ['note', '=ilike', `%OT%${digits}%`]]);
    // Los nombres son AAAA/SXXXXX; se admite también el formato SO1794.
    else groups.push([['name', 'ilike', `S${digits.padStart(5, '0')}`], ['name', 'ilike', `SO${digits}`]]);
    return ' ';
  });
  for (const term of rest.split(/\s+/).filter(t => /[\p{L}\p{N}]/u.test(t))) {
    groups.push(TEXT_FIELDS.map((field): Leaf => [field, 'ilike', term]));
  }
  return groups.slice(0, MAX_TERMS).flatMap(anyOf);
}
