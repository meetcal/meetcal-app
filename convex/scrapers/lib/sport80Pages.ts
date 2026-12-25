import { isRecord, kindOf } from '../../lib/json';

type Dict = Record<string, unknown>;

export type Sport80Env = { RANKINGS_DOMAIN_URL: string; SERVICES_API_PUBLIC_KEY: string };

export function readSport80Env(json: string): Sport80Env {
  let env: unknown;
  try {
    env = JSON.parse(json);
  } catch {
    throw new Error('sport80: window.env on the rankings page is not JSON');
  }
  if (!isRecord(env)) throw new Error('sport80: window.env on the rankings page is not an object');
  const value = (key: keyof Sport80Env): string => {
    const found = typeof env[key] === 'number' ? String(env[key]) : env[key];
    if (typeof found !== 'string' || found.trim() === '') throw new Error(`sport80: window.env has no ${key} (the rankings page changed?)`);
    return found;
  };
  const RANKINGS_DOMAIN_URL = value('RANKINGS_DOMAIN_URL');
  if (!URL.canParse(RANKINGS_DOMAIN_URL)) throw new Error(`sport80: window.env RANKINGS_DOMAIN_URL is not a URL (${JSON.stringify(RANKINGS_DOMAIN_URL)})`);
  return { RANKINGS_DOMAIN_URL, SERVICES_API_PUBLIC_KEY: value('SERVICES_API_PUBLIC_KEY') };
}

export function readTablePage(body: unknown): Dict {
  if (!isRecord(body)) throw new Error(`the table response is ${kindOf(body)}, not an object`);
  return body;
}

export function pageRows(page: Dict): Dict[] {
  const { data } = page;
  if (data === undefined || data === null) return [];
  if (!Array.isArray(data)) throw new Error(`the table's data is ${kindOf(data)}, not a list of rows`);
  return data.map((row: unknown, i) => {
    if (!isRecord(row)) throw new Error(`the table's row ${i} is not an object`);
    return row;
  });
}
