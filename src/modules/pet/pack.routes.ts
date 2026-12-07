import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { SupabaseClient } from '@supabase/supabase-js';
import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';

const itemSchema = {
  type: 'object',
  required: ['itemId', 'category'],
  additionalProperties: false,
  properties: {
    itemId: { type: 'string', pattern: '^[a-z][a-z0-9_]{0,63}$' },
    category: { type: 'string', enum: ['hats', 'clothes', 'accessories'] },
  },
};

type WardrobeItem = { itemId: string; category: 'hats' | 'clothes' | 'accessories' };

function wardrobe(client: SupabaseClient, userId: string) {
  return client.from('pet_wardrobe').select('category,outfit_id').eq('user_id', userId);
}

function session(request: FastifyRequest) {
  if (!request.user || !request.accessToken) {
    throw new AppError({
      code: ErrorCode.INVALID_ACCESS_TOKEN,
      statusCode: 401,
      message: 'Authentication required',
    });
  }
  return { userId: request.user.id, token: request.accessToken };
}

type PurchaseResult =
  | { status: 'ok'; balance: number; unopened: number }
  | { status: 'insufficient'; shortfall: number };
type OpeningResult =
  | { status: 'ok'; item: string; duplicate: boolean; unopened: number }
  | { status: 'empty' };
type BatchOpeningResult =
  | {
      status: 'ok';
      rewards: Array<{ item: string; rarity: string; duplicate: boolean; refund: number }>;
      balance: number;
      unopened: number;
    }
  | { status: 'insufficient'; unopened: number };

const packDocs = {
  tags: ['Pet Packs'],
  security: [{ bearerAuth: [] }],
};

const costumeArtwork = Array.from(
  { length: 13 },
  (_, index) => `navipet-${index + 12}.png`,
);

const packRoutes: FastifyPluginAsync = (app) => {
  const auth = { preHandler: app.authenticate };
  const clientFor = (request: FastifyRequest) =>
    app.supabase.forAccessToken(session(request).token);

  app.get('/pet/assets', {
    schema: {
      tags: packDocs.tags,
      summary: 'List pet costume artwork',
      response: {
        200: {
          type: 'object',
          required: ['assets'],
          properties: {
            assets: {
              type: 'array',
              items: {
                type: 'object',
                required: ['filename', 'url'],
                properties: {
                  filename: { type: 'string' },
                  url: { type: 'string', format: 'uri' },
                },
              },
            },
          },
        },
      },
    },
  }, async () => {
    const bucket = app.supabase.publicClient.storage.from('navipet-art');
    return {
      assets: costumeArtwork.map(filename => ({
        filename,
        url: bucket.getPublicUrl(filename).data.publicUrl,
      })),
    };
  });

  app.get('/pet/packs', { ...auth, schema: packDocs }, async (request, reply) => {
    const client = clientFor(request);
    const [packs, wallet, items] = await Promise.all([
      client.rpc('get_pet_packs'),
      client.rpc('get_pet_gems'),
      wardrobe(client, session(request).userId),
    ]);

    const inventory = packs.data as { unopened: number; owned: string[] } | null;
    const balance = wallet.data as { balance: number } | null;
    if (packs.error || wallet.error || items.error || !inventory || !balance) {
      request.log.error({ codes: [packs.error?.code, wallet.error?.code, items.error?.code] }, 'Unable to load pet collection');
      return reply.code(503).send({ error: { message: 'Unable to load packs.' } });
    }
    return { ...inventory, balance: balance.balance, equipped: items.data };
  });

  app.post<{ Body: { quantity: number } }>('/pet/packs/buy', {
    ...auth,
    schema: { ...packDocs, body: { type: 'object', required: ['quantity'], additionalProperties: false, properties: { quantity: { type: 'integer', enum: [1, 5, 10] } } } },
  }, async (request, reply) => {
    const result = await clientFor(request).rpc('buy_pet_packs', { p_quantity: request.body.quantity });
    const data = result.data as PurchaseResult | null;
    if (result.error || !data) {
      request.log.error({ code: result.error?.code }, 'Unable to buy pet packs');
      return reply.code(503).send({ error: { message: 'Unable to buy packs.' } });
    }
    if (data.status === 'insufficient') {
      return reply.code(409).send({ error: { message: 'Not enough gems.', shortfall: data.shortfall } });
    }
    return data;
  });

  app.post<{ Body?: { catalogVersion?: number } }>('/pet/packs/open', {
    ...auth, schema: packDocs,
  }, async (request, reply) => {
    const draw = request.body?.catalogVersion === 2 ? 'open_pet_pack_v2' : 'open_pet_pack';
    const result = await clientFor(request).rpc(draw);
    const data = result.data as OpeningResult | null;
    if (result.error || !data) {
      request.log.error({ code: result.error?.code }, 'Unable to open pet pack');
      return reply.code(503).send({ error: { message: 'Unable to open pack.' } });
    }
    if (data.status === 'empty') {
      return reply.code(409).send({ error: { message: 'No unopened packs.' } });
    }
    return data;
  });

  app.post<{ Body: { quantity: number } }>('/pet/packs/open/batch', {
    ...auth,
    schema: {
      ...packDocs,
      body: {
        type: 'object',
        required: ['quantity'],
        additionalProperties: false,
        properties: { quantity: { type: 'integer', minimum: 1, maximum: 10 } },
      },
    },
  }, async (request, reply) => {
    const result = await clientFor(request).rpc('open_pet_packs_v3', {
      p_quantity: request.body.quantity,
    });
    const data = result.data as BatchOpeningResult | null;
    if (result.error || !data) {
      request.log.error({ code: result.error?.code }, 'Unable to open pet packs');
      return reply.code(503).send({ error: { message: 'Unable to open packs.' } });
    }
    if (data.status === 'insufficient') {
      return reply.code(409).send({
        error: { message: 'Not enough unopened packs.', unopened: data.unopened },
      });
    }
    return data;
  });

  app.get('/pet/wardrobe', { ...auth, schema: packDocs }, async (request, reply) => {
    const { data, error } = await wardrobe(clientFor(request), session(request).userId);
    if (error) {
      request.log.error({ code: error.code }, 'Unable to load pet wardrobe');
      return reply.code(503).send({ error: { message: 'Unable to load wardrobe.' } });
    }
    return { equipped: data };
  });

  app.put<{ Body: WardrobeItem }>('/pet/wardrobe', {
    ...auth, schema: { ...packDocs, body: itemSchema },
  }, async (request, reply) => {
    const { category, itemId } = request.body;
    const { error } = await clientFor(request).from('pet_wardrobe').upsert(
      { user_id: session(request).userId, category, outfit_id: itemId },
      { onConflict: 'user_id,category' },
    );
    if (error?.code === '23503') {
      return reply.code(409).send({ error: { message: 'You do not own this item.' } });
    }
    if (error?.code === '23514') {
      return reply.code(400).send({ error: { message: 'This item does not fit that category.' } });
    }
    if (error) {
      request.log.error({ code: error.code }, 'Unable to equip pet item');
      return reply.code(503).send({ error: { message: 'Unable to equip item.' } });
    }
    return reply.code(204).send();
  });

  app.delete<{ Params: WardrobeItem }>('/pet/wardrobe/:category/:itemId', {
    ...auth, schema: { ...packDocs, params: itemSchema },
  }, async (request, reply) => {
    const { category, itemId } = request.params;
    const { error } = await clientFor(request).from('pet_wardrobe').delete()
      .eq('user_id', session(request).userId).eq('category', category).eq('outfit_id', itemId);
    if (error) {
      request.log.error({ code: error.code }, 'Unable to remove pet item');
      return reply.code(503).send({ error: { message: 'Unable to remove item.' } });
    }
    return reply.code(204).send();
  });
  return Promise.resolve();
};

export default packRoutes;
