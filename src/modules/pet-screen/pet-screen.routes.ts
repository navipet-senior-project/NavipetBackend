import type { FastifyPluginAsyncTypebox } from '@fastify/type-provider-typebox';
import { GraphQLError, parse, visit } from 'graphql';
import mercurius from 'mercurius';

import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { PetScreenRouteSchema, petScreenSchema } from './pet-screen.schema.js';
import { createPetScreenLoader } from './pet-screen.service.js';

type PetScreenContext = {
  openPetScreen: () => ReturnType<ReturnType<typeof createPetScreenLoader>>;
};

function invalidQuery() {
  return new AppError({
    code: ErrorCode.VALIDATION_ERROR, statusCode: 400, message: 'Invalid GraphQL request',
  });
}

const petScreenRoutes: FastifyPluginAsyncTypebox = async (app) => {
  const loadPetScreen = createPetScreenLoader();

  await app.register(mercurius, {
    schema: petScreenSchema,
    routes: false,
    graphiql: false,
    allowBatchedQueries: false,
    cache: false,
    queryDepth: 8,
    errorFormatter: (execution) => ({
      statusCode: 200,
      response: execution,
    }),
  });
  app.graphql.defineResolvers<PetScreenContext>({
    Query: { ready: () => true },
    Mutation: {
      openPetScreen: (_root: unknown, _args: unknown, context) => context.openPetScreen(),
    },
  });

  app.post('/graphql/pet-screen', {
    onRequest: app.authenticate,
    bodyLimit: Math.min(8192, app.config.BODY_LIMIT_BYTES),
    schema: PetScreenRouteSchema,
  }, async (request, reply) => {
    const { user, accessToken } = request;
    if (!user || !accessToken) {
      throw new AppError({
        code: ErrorCode.INVALID_ACCESS_TOKEN, statusCode: 401, message: 'Authentication required',
      });
    }
    const { query, variables, operationName } = request.body;
    let screen: ReturnType<typeof loadPetScreen> | undefined;
    const context: PetScreenContext = {
      openPetScreen: () => {
        screen ??= loadPetScreen(app.supabase.forAccessToken(accessToken), user.id, request.log);
        return screen;
      },
    };
    try {
      // Parse explicitly so this HTTP endpoint only accepts GraphQL text.
      const document = parse(query, { maxTokens: 256 });
      if (app.config.NODE_ENV === 'production') {
        visit(document, {
          Field({ name }) {
            if (name.value === '__schema' || name.value === '__type') throw invalidQuery();
          },
        });
      }
      const result = await reply.graphql<Record<string, unknown>>(
        document, context, variables ?? undefined, operationName ?? undefined,
      );
      if (result.data === undefined) throw invalidQuery();
      return {
        data: result.data,
        ...(result.errors && {
          errors: result.errors.map(({ path }) => ({
            message: 'Unable to load pet screen data.',
            ...(path === undefined ? {} : { path }),
          })),
        }),
      };
    } catch (error) {
      if (error instanceof GraphQLError ||
          (error instanceof Error && 'code' in error && error.code === 'MER_ERR_GQL_VALIDATION')) {
        throw invalidQuery();
      }
      throw error;
    }
  });
};

export default petScreenRoutes;
