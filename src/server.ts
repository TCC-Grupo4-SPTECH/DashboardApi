import { createApp } from './app.js';
import { env } from './config/env.js';

const app = createApp();

app.listen(env.port, () => {
  console.info(`Dashboard API em execução na porta ${env.port}.`);
});
