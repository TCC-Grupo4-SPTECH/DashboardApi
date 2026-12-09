import { Router } from 'express';
import { getQueryFilters, filterDataset } from '../../shared/http/query-filter.js';
import { DashboardService } from './dashboard.service.js';
import { ALLOWED_RADII_KM, DeforestationAnalysisService } from '../analysis/deforestation-analysis.service.js';
import { DeforestationDataError } from '../analysis/deforestation-data.js';
import { DeforestationService, DeforestationServiceError } from './deforestation.service.js';
import { FIRE_ALLOWED_RADII_KM, FireAnalysisService, FireDataError } from '../analysis/fire-analysis.service.js';
import {
  WeatherService,
  WeatherServiceError,
  type WeatherCoordinates,
} from './weather.service.js';

const service = new DashboardService();
const deforestationService = new DeforestationService();
const weatherService = new WeatherService();
const deforestationAnalysisService = new DeforestationAnalysisService();
const fireAnalysisService = new FireAnalysisService();

export const dashboardRouter = Router();

dashboardRouter.get('/map/deforestation', async (_request, response) => {
  response.set('Cache-Control', 'private, no-store');

  try {
    response.status(200).json({ data: await deforestationService.getMapUrl() });
  } catch (error) {
    if (error instanceof DeforestationServiceError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    throw error;
  }
});

dashboardRouter.get('/analysis/deforestation', async (request, response) => {
  const rawRadius = request.query.radiusKm;
  const radiusKm = rawRadius === undefined ? 5 : typeof rawRadius === 'string' ? Number(rawRadius) : Number.NaN;

  if (!(ALLOWED_RADII_KM as readonly number[]).includes(radiusKm)) {
    response.status(400).json({ error: `O filtro 'radiusKm' deve ser um destes valores: ${ALLOWED_RADII_KM.join(', ')}.` });
    return;
  }

  try {
    response.set('Cache-Control', 'private, max-age=300');
    response.status(200).json({ data: await deforestationAnalysisService.getAnalysis(radiusKm) });
  } catch (error) {
    if (error instanceof DeforestationDataError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    throw error;
  }
});

dashboardRouter.get('/analysis/fire', async (request, response) => {
  const rawYear = request.query.year;
  const rawRadius = request.query.radiusKm;
  const year = typeof rawYear === 'string' && /^\d{4}$/.test(rawYear) ? Number(rawYear) : new Date().getFullYear();
  const radiusKm = rawRadius === undefined ? 10 : typeof rawRadius === 'string' ? Number(rawRadius) : Number.NaN;

  if (rawYear !== undefined && (typeof rawYear !== 'string' || !/^\d{4}$/.test(rawYear))) {
    response.status(400).json({ error: "O filtro 'year' deve conter um ano de quatro dígitos." });
    return;
  }
  if (!(FIRE_ALLOWED_RADII_KM as readonly number[]).includes(radiusKm)) {
    response.status(400).json({ error: `O filtro 'radiusKm' deve ser um destes valores: ${FIRE_ALLOWED_RADII_KM.join(', ')}.` });
    return;
  }

  try {
    response.set('Cache-Control', 'private, max-age=300');
    response.status(200).json({ data: await fireAnalysisService.getAnalysis(year, radiusKm) });
  } catch (error) {
    if (error instanceof FireDataError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }
    throw error;
  }
});

dashboardRouter.get('/general/kpi', async (request, response) => {
  const rawYear = request.query.year;
  const year = typeof rawYear === 'string' && /^\d{4}$/.test(rawYear)
    ? Number(rawYear)
    : new Date().getFullYear();

  if (rawYear !== undefined && (typeof rawYear !== 'string' || !/^\d{4}$/.test(rawYear))) {
    response.status(400).json({ error: "O filtro 'year' deve conter um ano de quatro dígitos." });
    return;
  }

  response.status(200).json({ data: await service.getGeneralKpis(year) });
});

dashboardRouter.get('/general/history', async (_request, response) => {
  response.status(200).json({ data: await service.getGeneralHistory() });
});

dashboardRouter.get('/map/macaw', async (request, response) => {
  const filters = getQueryFilters(request);
  const data = filterDataset(await service.getMacawMap(), filters);
  response.status(200).json({ data, filters });
});

dashboardRouter.get('/weather/predict', async (request, response) => {
  const region = request.query.region;

  if (typeof region !== 'string' || !region.trim()) {
    response.status(400).json({ error: "O filtro 'region' é obrigatório e deve ter um único valor." });
    return;
  }

  const rawDays = request.query.days;
  const days = typeof rawDays === 'string' && /^[1-3]$/.test(rawDays) ? Number(rawDays) : 3;

  if (rawDays !== undefined && (typeof rawDays !== 'string' || !/^[1-3]$/.test(rawDays))) {
    response.status(400).json({ error: "O filtro 'days' deve ser um número entre 1 e 3." });
    return;
  }

  try {
    const data = await weatherService.getForecast(region.trim(), days);
    response.status(200).json({ data });
  } catch (error) {
    if (error instanceof WeatherServiceError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    throw error;
  }
});

dashboardRouter.get('/weather/current', async (request, response) => {
  let coordinates: WeatherCoordinates[];

  try {
    coordinates = parseCoordinates(request.query.coordinates);
  } catch (error) {
    response.status(400).json({ error: error instanceof Error ? error.message : 'Coordenadas inválidas.' });
    return;
  }

  try {
    const rawDays = request.query.days;
    const days = typeof rawDays === 'string' && /^[1-3]$/.test(rawDays) ? Number(rawDays) : undefined;

    if (rawDays !== undefined && days === undefined) {
      response.status(400).json({ error: "O filtro 'days' deve ser um número entre 1 e 3." });
      return;
    }

    response.status(200).json({ data: await weatherService.getWeatherByCoordinates(coordinates, days) });
  } catch (error) {
    if (error instanceof WeatherServiceError) {
      response.status(error.statusCode).json({ error: error.message });
      return;
    }

    throw error;
  }
});

function parseCoordinates(value: unknown): WeatherCoordinates[] {
  const entries = typeof value === 'string'
    ? [value]
    : Array.isArray(value) && value.every((entry) => typeof entry === 'string')
      ? value
      : undefined;

  if (!entries?.length) {
    throw new Error("Informe ao menos uma coordenada no filtro 'coordinates'.");
  }

  if (entries.length > 25) {
    throw new Error("O filtro 'coordinates' aceita no máximo 25 coordenadas por requisição.");
  }

  const coordinates = entries.map((entry) => {
    const [rawLatitude, rawLongitude, ...extra] = entry.split(',').map((part) => part.trim());
    const latitude = Number(rawLatitude);
    const longitude = Number(rawLongitude);

    if (
      extra.length > 0 || !Number.isFinite(latitude) || !Number.isFinite(longitude)
      || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180
    ) {
      throw new Error(`Coordenada inválida: '${entry}'. Use o formato latitude,longitude.`);
    }

    return { key: `${latitude},${longitude}`, latitude, longitude };
  });

  if (new Set(coordinates.map(({ key }) => key)).size !== coordinates.length) {
    throw new Error("O filtro 'coordinates' não pode conter coordenadas repetidas.");
  }

  return coordinates;
}
