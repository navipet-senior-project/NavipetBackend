import Type from 'typebox';

import { ErrorResponseSchema } from '../../common/errors/error-response.schema.js';

export const packRarities = ['common', 'uncommon', 'rare', 'epic', 'legendary'] as const;
export type PackRarity = (typeof packRarities)[number];
const RaritySchema = Type.Union(packRarities.map((rarity) => Type.Literal(rarity)));

export const PackCatalogRouteSchema = {
  tags: ['Pet Packs'],
  security: [{ bearerAuth: [] }],
  summary: 'Get pet pack rewards and odds',
  description: 'Lists pack items with public artwork URLs and rarity tiers from common to legendary. '
    + 'Each populated tier has a chance equal to its weight divided by the total weight of populated tiers. '
    + 'Empty tiers have zero chance. Items within a tier are equally likely.',
  response: {
    200: Type.Object({
      tiers: Type.Array(Type.Object({
        rarity: RaritySchema,
        weight: Type.Integer({ minimum: 1 }),
        chance: Type.Number({ minimum: 0, maximum: 1 }),
        duplicateRefund: Type.Integer({ minimum: 0, description: 'Gems refunded for an owned item.' }),
      })),
      items: Type.Array(Type.Object({
        itemId: Type.String(),
        name: Type.String(),
        category: Type.Union([Type.Literal('hats'), Type.Literal('clothes'), Type.Literal('accessories')]),
        rarity: RaritySchema,
        imageUrl: Type.String({ format: 'uri' }),
      })),
    }, { $id: 'PetPackCatalogResponse', description: 'Pack tiers, odds, and item catalog.' }),
    401: ErrorResponseSchema('Access token is missing, invalid, or expired.'),
    503: ErrorResponseSchema('Unable to load the pet pack catalog.'),
  },
};
