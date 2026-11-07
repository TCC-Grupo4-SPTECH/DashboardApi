import { GetObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { env } from '../../config/env.js';

const expiresIn = 900;

export class DeforestationServiceError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
  }
}

export class DeforestationService {
  private client?: S3Client;

  async getMapUrl(): Promise<{ url: string; expiresIn: number }> {
    const { region, s3Bucket, deforestationKey } = env.aws;

    if (!region || !s3Bucket) {
      throw new DeforestationServiceError(
        'AWS_REGION e AWS_S3_BUCKET devem estar configurados para o mapa de desmatamento.',
        503,
      );
    }

    this.client ??= new S3Client({ region });

    try {
      const url = await getSignedUrl(
        this.client,
        new GetObjectCommand({ Bucket: s3Bucket, Key: deforestationKey }),
        { expiresIn },
      );

      return { url, expiresIn };
    } catch {
      throw new DeforestationServiceError(
        'Não foi possível gerar o link do mapa de desmatamento. Verifique as credenciais AWS da API.',
        502,
      );
    }
  }
}
