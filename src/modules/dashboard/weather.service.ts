import { env } from '../../config/env.js';

type WeatherLocation = {
  name: string;
  region: string;
  country: string;
  lat: number;
  lon: number;
  localtime: string;
};

type WeatherCurrent = {
  last_updated: string;
  temp_c: number;
  feelslike_c: number;
  humidity: number;
  wind_kph: number;
  precip_mm: number;
  condition: { text: string; code: number };
};

type WeatherApiResponse = {
  location: WeatherLocation;
  current: WeatherCurrent;
  forecast: {
    forecastday: Array<{
      date: string;
      day: {
        maxtemp_c: number;
        mintemp_c: number;
        avgtemp_c: number;
        daily_chance_of_rain: number;
        totalprecip_mm: number;
        maxwind_kph: number;
        condition: { text: string; code: number };
      };
    }>;
  };
};

type WeatherApiCurrentResponse = { location: WeatherLocation; current: WeatherCurrent };

export type WeatherCoordinates = { key: string; latitude: number; longitude: number };

export class WeatherServiceError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export class WeatherService {
  async getForecast(region: string, days: number) {
    const data = await this.request<WeatherApiResponse>('forecast.json', region, {
      days: String(days),
      lang: 'pt',
      aqi: 'no',
      alerts: 'no',
    });

    return toForecastResponse(data, region);
  }

  async getWeatherByCoordinates(coordinates: WeatherCoordinates[], days?: number) {
    const path = days === undefined ? 'current.json' : 'forecast.json';
    const parameters: Record<string, string> = days === undefined
      ? { lang: 'pt' }
      : { days: String(days), lang: 'pt', aqi: 'no', alerts: 'no' };

    const entries = await Promise.all(coordinates.map(async ({ key, latitude, longitude }) => [
      key,
      await this.request<WeatherApiCurrentResponse | WeatherApiResponse>(
        path,
        `${latitude},${longitude}`,
        parameters,
      ),
    ] as const));

    return Object.fromEntries(entries);
  }

  private async request<T>(path: string, query: string, parameters: Record<string, string>): Promise<T> {
    if (!env.weatherApiKey) {
      throw new WeatherServiceError('WEATHER_API_KEY não está configurada.', 503);
    }

    const url = new URL(path, env.weatherApiBaseUrl);
    url.searchParams.set('key', env.weatherApiKey);
    url.searchParams.set('q', query);
    Object.entries(parameters).forEach(([key, value]) => url.searchParams.set(key, value));

    const abortController = new AbortController();
    const timeout = setTimeout(() => abortController.abort(), env.weatherRequestTimeoutMs);
    let response: Response;

    try {
      response = await fetch(url, { signal: abortController.signal });
    } catch {
      if (abortController.signal.aborted) {
        throw new WeatherServiceError('A consulta de previsão do tempo excedeu o tempo máximo.', 504);
      }

      throw new WeatherServiceError('Não foi possível acessar o serviço de previsão do tempo.', 502);
    } finally {
      clearTimeout(timeout);
    }

    if (!response.ok) {
      const apiError = await getApiError(response);
      throw new WeatherServiceError(
        apiError.message ?? 'Não foi possível obter a previsão para a localização informada.',
        apiError.code === 1006 ? 404 : 502,
      );
    }

    return await response.json() as T;
  }
}

async function getApiError(response: Response): Promise<{ code?: number; message?: string }> {
  try {
    const body = await response.json() as { error?: { code?: unknown; message?: unknown } };
    return {
      code: typeof body.error?.code === 'number' ? body.error.code : undefined,
      message: typeof body.error?.message === 'string' ? body.error.message : undefined,
    };
  } catch {
    return {};
  }
}

function toForecastResponse(data: WeatherApiResponse, requestedRegion: string) {
  return {
    requestedRegion,
    location: {
      name: data.location.name,
      region: data.location.region,
      country: data.location.country,
      latitude: data.location.lat,
      longitude: data.location.lon,
      localTime: data.location.localtime,
    },
    current: {
      updatedAt: data.current.last_updated,
      temperatureCelsius: data.current.temp_c,
      feelsLikeCelsius: data.current.feelslike_c,
      humidity: data.current.humidity,
      windKph: data.current.wind_kph,
      precipitationMm: data.current.precip_mm,
      condition: data.current.condition,
    },
    forecast: data.forecast.forecastday.map(({ date, day }) => ({
      date,
      maxTemperatureCelsius: day.maxtemp_c,
      minTemperatureCelsius: day.mintemp_c,
      averageTemperatureCelsius: day.avgtemp_c,
      rainChancePercentage: day.daily_chance_of_rain,
      precipitationMm: day.totalprecip_mm,
      maxWindKph: day.maxwind_kph,
      condition: day.condition,
    })),
  };
}
