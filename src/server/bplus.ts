import { Agent, fetch } from 'undici';
import { config } from './config.js';
import { AppError, errors } from './errors.js';

export interface Contract {
  id: string;
  number: string;
  clientName: string;
  amount?: string | number;
  paid?: string | number;
  rest?: string | number;
  statusId?: string;
  planReady?: string;
  shipDate?: string;
}

const dispatcher = new Agent({ connect: { timeout: config.bplus.connectTimeoutMs } });
const mockContracts: Contract[] = [
  { id: '1001', number: 'ЛТ-2026/001', clientName: 'ООО «Лотос»', amount: 250000, paid: 125000, rest: 125000 },
  { id: '1002', number: 'ЛТ-2026/001', clientName: 'ООО «Лотос»', amount: 75000, paid: 0, rest: 75000 },
  { id: '1003', number: 'ЛТ-2026/002', clientName: 'ООО «Север»', amount: 180000, paid: 180000, rest: 0 },
];

function rowsFromPayload(payload: unknown): Record<string, unknown>[] {
  if (!payload || typeof payload !== 'object') return [];
  const root = payload as Record<string, unknown>;
  const data = root.data ?? root.response ?? root.items ?? root.list ?? root.contracts ?? root;
  if (Array.isArray(data)) return data.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object');
  if (data && typeof data === 'object') {
    const nested = data as Record<string, unknown>;
    const rows = nested.items ?? nested.list ?? nested.contracts ?? nested.rows;
    if (Array.isArray(rows)) return rows.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === 'object');
    if (nested.item && typeof nested.item === 'object') return [nested.item as Record<string, unknown>];
    return [nested];
  }
  return [];
}

function optionalString(value: unknown): string | undefined {
  return value === undefined || value === null ? undefined : String(value);
}

export function normalizeContract(row: Record<string, unknown>): Contract {
  const id = row.id ?? row.contract_id;
  if (id === undefined || id === null || String(id) === '') {
    throw new AppError(502, 'BPLUS_INVALID_RESPONSE', 'Сервис договоров вернул некорректные данные');
  }
  return {
    id: String(id),
    number: String(row.number || row.contract_no || ''),
    clientName: String(row.client_name ?? row.client ?? row.customer_name ?? ''),
    amount: row.amount as string | number | undefined,
    paid: row.paid as string | number | undefined,
    rest: row.rest as string | number | undefined,
    statusId: optionalString(row.status_id),
    planReady: optionalString(row.plan_ready),
    shipDate: optionalString(row.ship_date),
  };
}

async function request(params: Record<string, string>): Promise<unknown> {
  if (config.bplus.mock) return null;
  if (!config.bplus.token) {
    throw new AppError(503, 'BPLUS_NOT_CONFIGURED', 'Интеграция с сервисом договоров не настроена');
  }
  const url = new URL(config.bplus.baseUrl);
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.bplus.timeoutMs);
  try {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const response = await fetch(url, {
          headers: { 'X-Bp-Api-Token': config.bplus.token, Accept: 'application/json' },
          dispatcher,
          signal: controller.signal,
        });
        if ([502, 503, 504].includes(response.status) && attempt === 0) continue;
        if (response.status === 401 || response.status === 403) {
          throw new AppError(403, 'BPLUS_ACCESS_DENIED', 'Нет доступа к данным договоров');
        }
        if (response.status === 404) {
          throw errors.notFound('CONTRACT_NOT_FOUND', 'Договор не найден или недоступен');
        }
        if (!response.ok) throw errors.bplusUnavailable();
        const payload: unknown = await response.json();
        if (payload && typeof payload === 'object' && (payload as Record<string, unknown>).result === false) {
          const body = payload as Record<string, unknown>;
          const code = String(body.message ?? body.error ?? '').toLocaleLowerCase('ru');
          if (code.includes('access') || code.includes('denied') || code.includes('нет прав')) {
            throw new AppError(403, 'BPLUS_ACCESS_DENIED', 'Нет доступа к данным договоров');
          }
          if (code.includes('notfound') || code.includes('not_found') || code.includes('не найден')) {
            throw errors.notFound('CONTRACT_NOT_FOUND', 'Договор не найден или недоступен');
          }
          throw errors.bplusUnavailable();
        }
        return payload;
      } catch (error) {
        if (error instanceof AppError) throw error;
        lastError = error;
        if (controller.signal.aborted || attempt === 1) break;
      }
    }
    console.error('B+ request failed', lastError instanceof Error ? lastError.name : 'unknown');
    throw errors.bplusUnavailable();
  } finally {
    clearTimeout(timeout);
  }
}

export async function searchContracts(query: string, limit = 10): Promise<Contract[]> {
  if (config.bplus.mock) {
    const normalized = query.toLocaleLowerCase('ru');
    return mockContracts.filter((contract) =>
      `${contract.number} ${contract.clientName} ${contract.id}`.toLocaleLowerCase('ru').includes(normalized),
    ).slice(0, limit);
  }
  const payload = await request({ module: 'crm', action: 'list', entity: 'money.contracts', q: query, limit: String(limit) });
  return rowsFromPayload(payload).map(normalizeContract);
}

export async function getContract(externalId: string): Promise<Contract> {
  if (config.bplus.mock) {
    const contract = mockContracts.find((item) => item.id === externalId);
    if (!contract) throw errors.notFound('CONTRACT_NOT_FOUND', 'Договор не найден или недоступен');
    return contract;
  }
  const payload = await request({ module: 'crm', action: 'get', entity: 'money.contracts', id: externalId });
  const row = rowsFromPayload(payload)[0];
  if (!row) throw errors.notFound('CONTRACT_NOT_FOUND', 'Договор не найден или недоступен');
  return normalizeContract(row);
}

export function buildContractOpenUrl(externalId: string): string {
  if (!config.bplus.openUrlTemplate) {
    throw new AppError(503, 'BPLUS_URL_NOT_CONFIGURED', 'Ссылка на карточку договора ещё не настроена');
  }
  if (!config.bplus.openUrlTemplate.includes('{id}')) {
    throw new AppError(500, 'BPLUS_URL_NOT_CONFIGURED', 'Некорректный шаблон ссылки на договор');
  }
  const url = new URL(config.bplus.openUrlTemplate.replaceAll('{id}', encodeURIComponent(externalId)));
  if (url.protocol !== 'https:' || url.hostname !== config.bplus.webHost) {
    throw new AppError(500, 'BPLUS_URL_NOT_CONFIGURED', 'Недоверенный шаблон ссылки на договор');
  }
  return url.toString();
}
