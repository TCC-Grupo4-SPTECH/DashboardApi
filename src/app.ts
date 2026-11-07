import express from 'express';
import { dashboardRouter } from './modules/dashboard/dashboard.routes.js';

export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use('/dashboard', dashboardRouter);

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next;
    console.error(error);
    response.status(500).json({ error: 'Não foi possível obter os dados da dashboard.' });
  });

  return app;
}
