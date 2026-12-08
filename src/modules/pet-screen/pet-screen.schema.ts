import Type from 'typebox';

import { ErrorResponseSchema } from '../../common/errors/error-response.schema.js';

const fields = Type.Record(Type.String(), Type.Unknown());

export const PetScreenRouteSchema = {
  tags: ['Pet Screen'],
  summary: 'Claim the daily login reward and load the pet screen',
  security: [{ bearerAuth: [] }],
  body: Type.Object({
    query: Type.String({ minLength: 1, maxLength: 4096 }),
    operationName: Type.Optional(Type.Union([Type.String(), Type.Null()])),
    variables: Type.Optional(Type.Union([fields, Type.Null()])),
  }, { additionalProperties: false }),
  response: {
    200: Type.Object({
      data: Type.Union([fields, Type.Null()]),
      errors: Type.Optional(Type.Array(fields)),
    }, { $id: 'PetScreenGraphQLResponse', description: 'GraphQL data and any field errors.' }),
    400: ErrorResponseSchema('Malformed or invalid GraphQL request.'),
    401: ErrorResponseSchema('Access token is missing, invalid, or expired.'),
    413: ErrorResponseSchema('Request payload too large.'),
    422: ErrorResponseSchema('Invalid GraphQL request body.'),
    429: ErrorResponseSchema('Too many requests.'),
  },
};

export const petScreenSchema = /* GraphQL */ `
  type Query { ready: Boolean! }
  type Mutation { openPetScreen: PetScreen! }
  type PetScreen {
    dailyLoginEarned: Int
    nextResetAt: String!
    wallet: PetWallet
    wardrobe: [PetWardrobeItem!]
    catalog: PetCatalog
  }
  type PetWallet { balance: Int!, equippedOutfit: String, ownedOutfits: [String!]! }
  type PetWardrobeItem { category: String!, itemId: String! }
  type PetCatalog { tiers: [PetTier!]!, items: [PetItem!]! }
  type PetTier { rarity: String!, weight: Int!, chance: Float!, duplicateRefund: Int! }
  type PetItem { itemId: String!, name: String!, category: String!, rarity: String!, imageUrl: String! }
`;
