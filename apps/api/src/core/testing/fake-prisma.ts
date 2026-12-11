/**
 * Test helper: a tiny in-memory stand-in for a Prisma model delegate, covering the where-shapes
 * the services use (equality, null, in / not / lt / lte / gt / gte, nested objects, AND / OR).
 * Not used by application code.
 */
type Row = Record<string, any>;

export function matchesWhere(row: Row, where: Row | undefined): boolean {
  if (!where) return true;
  return Object.entries(where).every(([k, cond]) => {
    if (cond === undefined) return true;
    if (k === 'OR') return (cond as Row[]).some((c) => matchesWhere(row, c));
    if (k === 'AND') return (cond as Row[]).every((c) => matchesWhere(row, c));
    const v = row[k];
    if (cond === null) return v === null || v === undefined;
    if (cond instanceof Date) return v instanceof Date && v.getTime() === cond.getTime();
    if (typeof cond === 'object' && !Array.isArray(cond)) {
      const ops = ['in', 'notIn', 'not', 'lte', 'gte', 'lt', 'gt'];
      if (Object.keys(cond).some((x) => ops.includes(x))) {
        if ('in' in cond && !cond.in.includes(v)) return false;
        if ('notIn' in cond && cond.notIn.includes(v)) return false;
        if ('not' in cond && (cond.not === null ? v === null || v === undefined : v === cond.not)) return false;
        if ('lte' in cond && !(v <= cond.lte)) return false;
        if ('gte' in cond && !(v >= cond.gte)) return false;
        if ('lt' in cond && !(v < cond.lt)) return false;
        if ('gt' in cond && !(v > cond.gt)) return false;
        return true;
      }
      return v && typeof v === 'object' ? matchesWhere(v, cond) : false;
    }
    return v === cond;
  });
}

function sortBy(list: Row[], orderBy: any) {
  const o = Array.isArray(orderBy) ? orderBy[0] : orderBy;
  if (!o) return list;
  const [k, dir] = Object.entries(o)[0] as [string, 'asc' | 'desc'];
  return [...list].sort((a, b) => (a[k] < b[k] ? -1 : a[k] > b[k] ? 1 : 0) * (dir === 'desc' ? -1 : 1));
}

export function fakeTable(rows: Row[] = [], defaults: Row = {}) {
  let seq = rows.length;
  return {
    rows,
    async findFirst({ where, orderBy }: any = {}) {
      return sortBy(rows.filter((r) => matchesWhere(r, where)), orderBy)[0] ?? null;
    },
    async findUnique({ where }: any) {
      return rows.find((r) => r.id === where.id) ?? null;
    },
    async findUniqueOrThrow({ where }: any) {
      const r = rows.find((x) => x.id === where.id);
      if (!r) throw new Error('not found');
      return r;
    },
    async findMany({ where, orderBy }: any = {}) {
      return sortBy(rows.filter((r) => matchesWhere(r, where)), orderBy);
    },
    async count({ where }: any = {}) {
      return rows.filter((r) => matchesWhere(r, where)).length;
    },
    async groupBy({ by, where }: any) {
      const out = new Map<string, Row>();
      for (const r of rows.filter((x) => matchesWhere(x, where))) {
        const key = by.map((b: string) => r[b]).join('|');
        const g = out.get(key) ?? { ...Object.fromEntries(by.map((b: string) => [b, r[b]])), _count: { _all: 0 } };
        g._count._all++;
        out.set(key, g);
      }
      return [...out.values()];
    },
    async create({ data }: any) {
      const r = { id: `row${++seq}`, createdAt: new Date(), ...defaults, ...data };
      rows.push(r);
      return r;
    },
    async update({ where, data }: any) {
      return Object.assign(rows.find((r) => r.id === where.id)!, data);
    },
    async updateMany({ where, data }: any) {
      const hit = rows.filter((r) => matchesWhere(r, where));
      hit.forEach((r) => Object.assign(r, data));
      return { count: hit.length };
    },
  };
}
