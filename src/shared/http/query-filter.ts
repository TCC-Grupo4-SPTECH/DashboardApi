import type { Request } from 'express';

export type QueryFilters = Record<string, string | string[]>;

const reservedParameters = new Set(['limit', 'offset']);

/**
 * Todos os endpoints aceitam filtros livres por query string, por exemplo:
 * ?year=2026&region=amazonia&eventType=burned
 */
export function getQueryFilters(request: Request): QueryFilters {
  return Object.fromEntries(
    Object.entries(request.query)
      .filter(([key, value]) => !reservedParameters.has(key) && typeof value !== 'undefined')
      .map(([key, value]) => [key, normalizeQueryValue(value)]),
  );
}

function normalizeQueryValue(value: unknown): string | string[] {
  if (Array.isArray(value)) {
    return value.map(String);
  }

  return String(value);
}

function getValue(record: Record<string, unknown>, path: string): unknown {
  return path.split('.').reduce<unknown>((current, segment) => {
    if (!current || typeof current !== 'object' || Array.isArray(current)) {
      return undefined;
    }

    return (current as Record<string, unknown>)[segment];
  }, record);
}

function matches(record: Record<string, unknown>, filters: QueryFilters): boolean {
  return Object.entries(filters).every(([key, expected]) => {
    const actual = getValue(record, key);
    const expectedValues = Array.isArray(expected) ? expected : [expected];

    return expectedValues.some((value) => String(actual).toLowerCase() === value.toLowerCase());
  });
}

/** Aplica filtros quando a origem for uma lista de registros. Objetos agregados são preservados. */
export function filterDataset(data: unknown, filters: QueryFilters): unknown {
  if (Object.keys(filters).length === 0) {
    return data;
  }

  if (isFeatureCollection(data)) {
    return {
      ...data,
      features: data.features.filter((feature) => matches(feature.properties ?? {}, filters)),
    };
  }

  if (!Array.isArray(data)) {
    return data;
  }

  return data.filter(
    (item): item is Record<string, unknown> =>
      Boolean(item) && typeof item === 'object' && !Array.isArray(item) && matches(item as Record<string, unknown>, filters),
  );
}

function isFeatureCollection(value: unknown): value is {
  type: 'FeatureCollection';
  features: Array<{ properties?: Record<string, unknown> | null }>;
} {
  return Boolean(value) && typeof value === 'object' &&
    (value as { type?: string }).type === 'FeatureCollection' &&
    Array.isArray((value as { features?: unknown }).features);
}
