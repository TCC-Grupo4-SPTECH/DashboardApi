# Dashboard API

API em TypeScript que disponibiliza dados de avistamentos do MySQL, dados meteorológicos da WeatherAPI e um link para o GeoJSON de desmatamento no S3.

## Configuração

1. Use Node.js 20 ou superior.
2. Copie `.env.example` para `.env` e informe `MYSQL_HOST`, `MYSQL_USER`, `MYSQL_PASSWORD` e `MYSQL_DATABASE`.
3. Execute `npm install` e `npm run dev`.

`MYSQL_PORT` tem padrão `3306` e `MYSQL_CONNECTION_LIMIT` tem padrão `10`.
Para as rotas de clima, configure `WEATHER_API_KEY` no `.env`. Para o mapa de desmatamento, configure `AWS_REGION`, `AWS_S3_BUCKET` e autentique pela cadeia padrão da AWS (IAM Role, perfil AWS ou variáveis de credencial). As demais rotas não exigem configuração AWS.

## Endpoints

| Método | Caminho | Origem | Filtros |
| --- | --- | --- | --- |
| GET | `/dashboard/general/kpi` | Tabela `avistamento` | `year` (opcional; padrão: ano atual) |
| GET | `/dashboard/general/history` | View `dashboard_tcc.vw_avistamentos_mensal` | — |
| GET | `/dashboard/map/macaw` | Tabela `avistamento` | `year`, `region`, `species` |
| GET | `/dashboard/map/deforestation` | URL temporária do GeoJSON no S3 | — |
| GET | `/dashboard/weather/predict` | WeatherAPI | `region` (obrigatório), `days` (1 a 3; opcional) |
| GET | `/dashboard/weather/current` | WeatherAPI | `coordinates` (obrigatório; repetível, até 25 itens), `days` (1 a 3; opcional) |

As antigas rotas `/dashboard/general/kpis` (plural), `/dashboard/hist/macaw` e `/dashboard/map` foram removidas e retornam HTTP 404.

### Mapa de desmatamento

`GET /dashboard/map/deforestation` retorna `{ "data": { "url": "https://...", "expiresIn": 900 } }`. A API gera uma URL assinada de leitura, sem baixar ou processar o GeoJSON. O frontend baixa o arquivo diretamente do S3 e adiciona as feições ao mapa.

`DASHBOARD_DEFORESTATION_S3_KEY` tem padrão `dashboard/map/desmatamento_pantanal.geojson`. A identidade AWS da API precisa de `s3:GetObject` nesse objeto. O link tem validade solicitada de 15 minutos; credenciais temporárias podem expirar antes. Solicite um novo link ao precisar baixar novamente. A resposta da API usa `Cache-Control: private, no-store`.

O bucket precisa permitir `GET` por CORS para a origem do frontend. O link assinado permite ler o arquivo privado sem tornar o bucket público. Gerar o link não verifica a existência do objeto nem a validade das credenciais junto ao S3; falhas no download devem ser tratadas pelo frontend. Sem região ou bucket, o endpoint retorna 503; falha na assinatura retorna 502.

Exemplo com Leaflet, considerando uma instância `map` já criada:

```js
const linkResponse = await fetch('/dashboard/map/deforestation');
if (!linkResponse.ok) throw new Error('Não foi possível obter o link de desmatamento.');
const { data } = await linkResponse.json();
const fileResponse = await fetch(data.url);
if (!fileResponse.ok) throw new Error('Não foi possível baixar o GeoJSON.');
const geojson = await fileResponse.json();
L.geoJSON(geojson).addTo(map);
```

O frontend ainda baixa e processa o arquivo inteiro. Para GeoJSONs grandes, tiles vetoriais ou simplificação das geometrias podem reduzir o tempo de carregamento e renderização.

### CORS do S3

A configuração está em [`config/s3-cors.json`](config/s3-cors.json). Ela permite leitura (`GET` e `HEAD`) a partir de qualquer origem (`AllowedOrigins: ["*"]`), incluindo requisições com `Range` e cabeçalhos de cache.

Depois de configurar as credenciais AWS, execute `npm run s3:cors`. O script usa `AWS_REGION` e `AWS_S3_BUCKET` do `.env`, consulta as regras atuais e atualiza somente as regras com os IDs do arquivo, preservando as demais. Por fim, consulta o S3 novamente para conferir a alteração. Se a consulta inicial falhar por autenticação ou permissão, nenhuma alteração é enviada. São necessárias as permissões IAM `s3:GetBucketCORS` e `s3:PutBucketCORS` no bucket.

O arquivo usa o formato da AWS CLI/SDK (`CORSRules`). Para colar no editor de CORS do console S3, use somente o array dentro de `CORSRules`. CORS não substitui a permissão `s3:GetObject`, a URL assinada ou credenciais válidas; não torna o bucket público.

### Clima

`/dashboard/weather/predict` consulta a WeatherAPI em tempo real pela região solicitada. `days` aceita valores de `1` a `3` e o padrão é `3`. A resposta contém `{ data }` com a localização, o clima atual e a previsão em campos normalizados.

`/dashboard/weather/current` recebe coordenadas no formato `latitude,longitude` e retorna a resposta atual da WeatherAPI para cada ponto, em `{ data: { "latitude,longitude": ... } }`. Repita o parâmetro `coordinates` para cada localização, com no máximo 25 itens por chamada. Ao informar `days`, a resposta de cada ponto também conterá `forecast.forecastday` com a previsão diária solicitada.

Exemplos: `/dashboard/weather/predict?region=pantanal&days=3` e `/dashboard/weather/current?coordinates=-18.999,-57.641&coordinates=-19.6,-56.95&days=3`.

`WEATHER_API_BASE_URL` tem padrão `https://api.weatherapi.com/v1/` e `WEATHER_REQUEST_TIMEOUT_MS` tem padrão `10000`. Sem chave, as rotas de clima retornam 503; localização não encontrada retorna 404, falha do provedor retorna 502 e timeout retorna 504.

### KPI geral

`GET /dashboard/general/kpi` consulta `SELECT * FROM avistamento`. A tabela deve possuir uma coluna de ano ou data (`year`, `ano`, `date`, `data`, `timestamp` ou `observed_at`), além de `habitat` e `área afetada` (também aceita `area afetada` ou `area_afetada`). Os booleanos aceitos são `true`/`false`, `1`/`0` e `sim`/`não`, incluindo colunas MySQL `TINYINT(1)` e `BIT(1)`.

A resposta traz totais e percentuais do ano solicitado e a comparação com o ano anterior. Quando o ano anterior não tiver avistamentos, o percentual de variação será `0`.

Os campos `deforestationGrowth` e `fireTrend` continuam mockados, com `mocked: true`, para preservar o formato da resposta: crescimento de `12.4%` e tendência `increase`. Eles não são calculados pelo banco.

### Histórico mensal

`GET /dashboard/general/history` consulta `SELECT * FROM dashboard_tcc.vw_avistamentos_mensal` e devolve os 12 meses com `currentYear`, `previousYear` e `historicalAverage`. A view aceita `month`/`mes` tanto numérico quanto por extenso em português. Para os valores, aceita `currentYear`, `previousYear` e `historicalAverage`, ou colunas anuais como `avistamentos_2026`, `avistamentos_2025` (a maior é o ano atual e a segunda o anterior) e `media_avistamentos_anos_anteriores`. Meses ausentes são preenchidos com zero.

O histórico mensal usa explicitamente o banco `dashboard_tcc`, independentemente de `MYSQL_DATABASE`.

### Mapa de araras

`GET /dashboard/map/macaw` consulta `SELECT * FROM avistamento` e retorna GeoJSON. Aceita `latitude`/`lat` e `longitude`/`lon`/`lng`/`long`; `yolo_class` fornece a espécie. Registros sem coordenadas numéricas são ignorados. Os filtros são aplicados após a leitura do banco.

## Permissões e execução

O usuário MySQL precisa de permissão `SELECT` na tabela `avistamento` do banco configurado e na view `dashboard_tcc.vw_avistamentos_mensal`. Não há criação ou importação automática de dados.

Para validar, execute `npm run typecheck` e `npm run lint`. Para executar a versão compilada, use `npm run build` e `npm start`.
