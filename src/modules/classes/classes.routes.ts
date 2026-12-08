import type { FastifyPluginCallbackTypebox } from '@fastify/type-provider-typebox';
import type { FastifyError } from 'fastify';

import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { createClassesService } from './classes.service.js';
import { CreateClassRouteSchema, DeleteClassRouteSchema, ListClassesRouteSchema, UpdateClassRouteSchema } from './classes.schema.js';

const classFieldHints = {
  classId: 'Use a valid UUID.',
  courseCode: 'Use 1 to 30 characters.',
  courseName: 'Use 1 to 100 characters.',
  building: 'Use text up to 100 characters.',
  room: 'Use text up to 100 characters.',
  weekdays: 'Use up to seven distinct weekday numbers from 1 (Monday) to 7 (Sunday).',
  isOnline: 'Use true or false.',
  startTime: 'Use a time such as 08:00 or 8:00 AM.',
  endTime: 'Use a time such as 09:15 or 9:15 AM.',
  time: 'Use a schedule range such as 8-8:50AM, up to 40 characters.',
};

function classWriteErrorHandler(error: FastifyError): never {
  if (error.validation === undefined) throw error;

  const issue = error.validation[0];
  const requiredProperties = issue?.params.requiredProperties;
  const field: unknown = Array.isArray(requiredProperties)
    ? requiredProperties[0]
    : issue?.instancePath.split('/')[1];
  let message = 'Invalid request body. Send an object containing only supported class fields.';
  if (typeof field === 'string' && Object.hasOwn(classFieldHints, field)) {
    message = issue?.keyword === 'required'
      ? `Missing required field \`${field}\`.`
      : `Invalid \`${field}\`. ${classFieldHints[field as keyof typeof classFieldHints]}`;
  }
  throw new AppError({ code: ErrorCode.VALIDATION_ERROR, statusCode: 422, message });
}

async function storageOperation<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); } catch (cause) {
    if (cause instanceof AppError) throw cause;
    throw new AppError({ code: ErrorCode.UPSTREAM_ERROR, statusCode: 502, message: 'Class storage unavailable', cause });
  }
}

const classesRoutes: FastifyPluginCallbackTypebox = (fastify, _options, done) => {
  const service = createClassesService(fastify.supabase, fastify.externalPlaces);

  fastify.get('/classes', { preHandler: fastify.authenticate, schema: ListClassesRouteSchema }, async (request) => ({
    classes: await storageOperation(() => service.list(request.accessToken as string)),
  }));

  fastify.post('/classes', {
    preHandler: fastify.authenticate,
    schema: CreateClassRouteSchema,
    errorHandler: classWriteErrorHandler,
  }, async (request, reply) => {
    const userId = request.user?.id;
    if (userId === undefined) {
      throw new AppError({ code: ErrorCode.INVALID_ACCESS_TOKEN, statusCode: 401, message: 'Authentication required' });
    }
    const created = await storageOperation(() => service.create(request.accessToken as string, userId, request.body));
    return reply.code(201).send({ class: created });
  });

  fastify.patch('/classes/:classId', {
    preHandler: fastify.authenticate,
    schema: UpdateClassRouteSchema,
    errorHandler: classWriteErrorHandler,
  }, async (request) => {
    if (Object.keys(request.body).length === 0) {
      throw new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: 422,
        message: 'At least one class field is required.',
      });
    }
    const updated = await storageOperation(() => service.update(request.accessToken as string, request.params.classId, request.body));
    if (updated === null) throw new AppError({ code: ErrorCode.NOT_FOUND, statusCode: 404, message: 'Class not found.' });
    return { class: updated };
  });

  fastify.delete('/classes/:classId', { preHandler: fastify.authenticate, schema: DeleteClassRouteSchema }, async (request, reply) => {
    const deleted = await storageOperation(() => service.delete(request.accessToken as string, request.params.classId));
    if (!deleted) throw new AppError({ code: ErrorCode.NOT_FOUND, statusCode: 404, message: 'Class not found.' });
    return reply.code(204).send();
  });

  done();
};

export default classesRoutes;
