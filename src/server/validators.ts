import { errors } from './errors.js';

export function requiredString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw errors.validation(`Поле ${field} обязательно`);
  const normalized = value.trim();
  if (!normalized || normalized.length > maxLength) throw errors.validation(`Некорректное поле ${field}`);
  return normalized;
}

export function optionalString(value: unknown, maxLength: number): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string' || value.length > maxLength) throw errors.validation();
  return value.trim();
}

export function uuid(value: unknown, field = 'id'): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
    throw errors.validation(`Некорректный ${field}`);
  }
  return value;
}

export function externalId(value: unknown): string {
  return requiredString(value, 'externalId', 255);
}

export function pageLimit(value: unknown, fallback = 50): number {
  if (value === undefined) return fallback;
  const limit = Number(value);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw errors.validation('Некорректный limit');
  return limit;
}
