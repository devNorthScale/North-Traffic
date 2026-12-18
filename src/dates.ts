/** Datas do painel são sempre texto `AAAA-MM-DD`, no fuso da conta de anúncio (é assim que o Meta entrega). */

export const isDate = (s: unknown): s is string => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** "Hoje" no fuso informado. Fuso desconhecido cai em UTC. */
export function todayIn(timezone: string, now: Date): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Quantos dias de `since` até `until`, contando os dois. */
export function daysInRange(since: string, until: string): number {
  return Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000) + 1;
}

/** Lista de dias de `since` até `until`, contando os dois. */
export function eachDay(since: string, until: string): string[] {
  const out: string[] = [];
  for (let d = since; d <= until; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Parte um intervalo em pedaços de até `size` dias, para as consultas ao Meta ficarem pequenas. */
export function chunkRange(since: string, until: string, size: number): [string, string][] {
  const out: [string, string][] = [];
  for (let start = since; start <= until; start = addDays(start, size)) {
    const end = addDays(start, size - 1);
    out.push([start, end > until ? until : end]);
  }
  return out;
}
