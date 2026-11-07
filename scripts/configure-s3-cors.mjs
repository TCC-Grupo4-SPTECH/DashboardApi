import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import process from 'node:process';
import console from 'node:console';
import { URL } from 'node:url';
import { S3Client, GetBucketCorsCommand, PutBucketCorsCommand } from '@aws-sdk/client-s3';

async function configureCors() {
  const region = process.env.AWS_REGION?.trim();
  const bucket = process.env.AWS_S3_BUCKET?.trim();
  if (!region || !bucket) throw new Error('Configure AWS_REGION e AWS_S3_BUCKET no .env.');

  const configuration = JSON.parse(await readFile(new URL('../config/s3-cors.json', import.meta.url), 'utf8'));
  if (!Array.isArray(configuration.CORSRules) || !configuration.CORSRules.length) {
    throw new Error('config/s3-cors.json precisa conter CORSRules.');
  }
  const managedIds = new Set(configuration.CORSRules.map((rule) => rule.ID));
  if (managedIds.has(undefined) || managedIds.size !== configuration.CORSRules.length) {
    throw new Error('Cada regra do arquivo precisa de um ID único.');
  }

  const client = new S3Client({ region });
  try {
    let existingRules = [];
    try {
      existingRules = (await client.send(new GetBucketCorsCommand({ Bucket: bucket }))).CORSRules ?? [];
    } catch (error) {
      if (error.name !== 'NoSuchCORSConfiguration') throw error;
    }

    const rules = [
      ...existingRules.filter((rule) => !managedIds.has(rule.ID)),
      ...configuration.CORSRules,
    ];
    if (rules.length > 100) throw new Error('A configuração resultante excede 100 regras de CORS.');
    if (isDeepStrictEqual(existingRules, rules)) {
      console.log('O CORS do S3 já corresponde à configuração.');
      return;
    }

    await client.send(new PutBucketCorsCommand({
      Bucket: bucket,
      CORSConfiguration: { CORSRules: rules },
    }));

    const applied = (await client.send(new GetBucketCorsCommand({ Bucket: bucket }))).CORSRules;
    if (!isDeepStrictEqual(applied, rules)) throw new Error('A leitura do S3 não confirmou as regras aplicadas.');
    console.log('CORS aplicado e conferido no S3. Regras de outras integrações foram preservadas.');
  } finally {
    client.destroy();
  }
}

configureCors().catch((error) => {
  console.error(`Não foi possível configurar o CORS: ${error.name}: ${error.message}`);
  process.exitCode = 1;
});
