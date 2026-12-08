import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { JwtVerifier } from '../../src/plugins/auth.js';
import { createSupabaseResources, type SupabaseResources } from '../../src/plugins/supabase.js';
import type {
  CampusDestinationRecord,
  ExternalPlaceRecord,
  ExternalPlacesGateway,
} from '../../src/modules/campus/campus.types.js';
import type { ClassRecord } from '../../src/modules/classes/classes.types.js';
import { buildTestApp, TEST_ENV } from '../helpers/build-test-app.js';

const anyString = expect.any(String) as unknown;

const verifiedUser = {
  id: '11111111-1111-4111-8111-111111111111',
  email: 'student@example.com',
  sessionPurpose: 'standard' as const,
};

function verifiedVerifier(): JwtVerifier {
  return { verify: vi.fn().mockResolvedValue(verifiedUser) };
}

function building(overrides: Partial<CampusDestinationRecord> = {}): CampusDestinationRecord {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    type: 'building',
    name: 'Vivian Engineering Center',
    code: 'VEC',
    aliases: [],
    parentDestinationId: null,
    buildingCode: 'VEC',
    roomNumber: null,
    floorNumber: null,
    latitude: null,
    longitude: null,
    outdoorDestinationLatitude: null,
    outdoorDestinationLongitude: null,
    arrivalRadiusMeters: null,
    source: 'csulb_building_names_codes',
    active: true,
    searchable: true,
    metadata: { categories: ['building'] },
    rank: 1,
    indoorDestinationId: null,
    ...overrides,
  };
}

function classRecord(overrides: Partial<ClassRecord> = {}): ClassRecord {
  return {
    id: '00000000-0000-4000-8000-0000000000c1',
    courseCode: 'CECS 491A',
    courseName: 'Software Engineering Project',
    building: 'Vivian Engineering Center',
    room: '3-3',
    weekdays: [1, 3, 5],
    startTime: '11:00',
    endTime: '12:15',
    isOnline: false,
    latitude: 33.783,
    longitude: -118.112,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

function externalPlace(overrides: Partial<ExternalPlaceRecord> = {}): ExternalPlaceRecord {
  return {
    id: 'mapbox-id-1',
    name: '1250 Bellflower Blvd',
    description: 'Long Beach, CA',
    latitude: 33.784,
    longitude: -118.113,
    ...overrides,
  };
}

function noExternal(): ExternalPlacesGateway {
  return { searchExternalPlaces: vi.fn().mockResolvedValue([]) };
}

function resources(overrides: Partial<SupabaseResources> = {}): SupabaseResources {
  return {
    ...createSupabaseResources(TEST_ENV),
    findBuildingByCode: vi.fn().mockResolvedValue(null),
    searchDestinations: vi.fn().mockResolvedValue([]),
    listClasses: vi.fn().mockResolvedValue([]),
    createClass: vi.fn().mockResolvedValue(classRecord()),
    updateClass: vi.fn().mockResolvedValue(classRecord()),
    deleteClass: vi.fn().mockResolvedValue(true),
    ...overrides,
  };
}

const createBody = {
  courseCode: 'CECS 491A',
  courseName: 'Software Engineering Project',
  building: 'VEC',
  room: '3-3',
  weekdays: [1, 3, 5],
  startTime: '11:00',
  endTime: '12:15',
};

describe('classes routes', () => {
  let app: FastifyInstance | undefined;

  afterEach(async () => {
    await app?.close();
  });

  it('rejects every route without a bearer token', async () => {
    app = await buildTestApp({}, { supabaseResources: resources(), externalPlaces: noExternal() });

    const responses = await Promise.all([
      app.inject({ method: 'GET', url: '/classes' }),
      app.inject({ method: 'POST', url: '/classes', payload: createBody }),
      app.inject({ method: 'PATCH', url: '/classes/00000000-0000-4000-8000-0000000000c1', payload: { room: '1-1' } }),
      app.inject({ method: 'DELETE', url: '/classes/00000000-0000-4000-8000-0000000000c1' }),
    ]);

    for (const response of responses) expect(response.statusCode).toBe(401);
  });

  it('lists the authenticated user classes', async () => {
    const listClasses = vi.fn().mockResolvedValue([classRecord()]);
    app = await buildTestApp(
      {},
      { supabaseResources: resources({ listClasses }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const response = await app.inject({
      method: 'GET',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
    });

    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      classes: [{ id: classRecord().id, courseCode: classRecord().courseCode, building: classRecord().building }],
    });
    expect(response.body).not.toContain('"latitude"');
    expect(listClasses).toHaveBeenCalledWith('valid-access-token');
  });

  it('resolves a CSULB building by code and creates the class', async () => {
    const createClass = vi.fn().mockResolvedValue(classRecord());
    const findBuildingByCode = vi.fn().mockResolvedValue(
      building({ latitude: 33.783, longitude: -118.112 }),
    );
    app = await buildTestApp(
      {},
      {
        supabaseResources: resources({ findBuildingByCode, createClass }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: createBody,
    });

    expect(response.statusCode).toBe(201);
    expect(findBuildingByCode).toHaveBeenCalledWith('VEC');
    expect(createClass).toHaveBeenCalledWith(
      'valid-access-token',
      verifiedUser.id,
      expect.objectContaining({
        building: 'Vivian Engineering Center',
        latitude: 33.783,
        longitude: -118.112,
      }),
    );
  });

  it('derives outdoor coordinates from Mapbox when a matched building has none', async () => {
    const createClass = vi.fn().mockResolvedValue(classRecord());
    const findBuildingByCode = vi.fn().mockResolvedValue(building());
    const searchExternalPlaces = vi.fn().mockResolvedValue([
      externalPlace({ name: 'Vivian Engineering Center', latitude: 33.785, longitude: -118.114 }),
    ]);
    app = await buildTestApp(
      {},
      {
        supabaseResources: resources({ findBuildingByCode, createClass }),
        externalPlaces: { searchExternalPlaces },
        authVerifier: verifiedVerifier(),
      },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: createBody,
    });

    expect(response.statusCode).toBe(201);
    expect(createClass).toHaveBeenCalledWith(
      'valid-access-token',
      verifiedUser.id,
      expect.objectContaining({ latitude: 33.785, longitude: -118.114 }),
    );
  });

  it('falls back to Mapbox forward geocoding for a non-CSULB address', async () => {
    const createClass = vi.fn().mockResolvedValue(classRecord({ building: '1250 Bellflower Blvd' }));
    const searchExternalPlaces = vi.fn().mockResolvedValue([externalPlace()]);
    app = await buildTestApp(
      {},
      {
        supabaseResources: resources({ createClass }),
        externalPlaces: { searchExternalPlaces },
        authVerifier: verifiedVerifier(),
      },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: { ...createBody, building: '1250 Bellflower Blvd, Long Beach, CA' },
    });

    expect(response.statusCode).toBe(201);
    expect(searchExternalPlaces).toHaveBeenCalledWith('1250 Bellflower Blvd, Long Beach, CA', 1);
    expect(createClass).toHaveBeenCalledWith(
      'valid-access-token',
      verifiedUser.id,
      expect.objectContaining({
        building: '1250 Bellflower Blvd',
        latitude: 33.784,
        longitude: -118.113,
      }),
    );
  });

  it('returns 404 when the building is neither a CSULB match nor a geocodable address', async () => {
    app = await buildTestApp(
      {},
      { supabaseResources: resources(), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: { ...createBody, building: 'zzzzzz-nonexistent' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('returns 502 when a matched CSULB building has no coordinates anywhere', async () => {
    const findBuildingByCode = vi.fn().mockResolvedValue(building());
    app = await buildTestApp(
      {},
      {
        supabaseResources: resources({ findBuildingByCode }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      },
    );

    const response = await app.inject({
      method: 'POST',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: createBody,
    });

    expect(response.statusCode).toBe(502);
    expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
  });

  it.each(['11:00', '10:59'])(
    'returns 422 when endTime (%s) is not later than startTime (11:00)',
    async (endTime) => {
      app = await buildTestApp(
        {},
        { supabaseResources: resources(), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
      );

      const response = await app.inject({
        method: 'POST',
        url: '/classes',
        headers: { authorization: 'Bearer valid-access-token' },
        payload: { ...createBody, startTime: '11:00', endTime },
      });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
    },
  );

  it('updates a class without re-resolving the building when building is omitted', async () => {
    const updateClass = vi.fn().mockResolvedValue(classRecord({ room: '1-1' }));
    const findBuildingByCode = vi.fn();
    app = await buildTestApp(
      {},
      {
        supabaseResources: resources({ updateClass, findBuildingByCode }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      },
    );

    const response = await app.inject({
      method: 'PATCH',
      url: '/classes/00000000-0000-4000-8000-0000000000c1',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: { room: '1-1' },
    });

    expect(response.statusCode).toBe(200);
    expect(findBuildingByCode).not.toHaveBeenCalled();
    expect(updateClass).toHaveBeenCalledWith(
      'valid-access-token',
      '00000000-0000-4000-8000-0000000000c1',
      { room: '1-1' },
    );
  });

  it('returns 422 for an empty update body', async () => {
    app = await buildTestApp(
      {},
      { supabaseResources: resources(), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const response = await app.inject({
      method: 'PATCH',
      url: '/classes/00000000-0000-4000-8000-0000000000c1',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: {},
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
  });

  it('returns 404 updating a class that does not exist', async () => {
    const updateClass = vi.fn().mockResolvedValue(null);
    app = await buildTestApp(
      {},
      { supabaseResources: resources({ updateClass }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const response = await app.inject({
      method: 'PATCH',
      url: '/classes/00000000-0000-4000-8000-0000000000c1',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: { room: '1-1' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it('deletes a class', async () => {
    const deleteClass = vi.fn().mockResolvedValue(true);
    app = await buildTestApp(
      {},
      { supabaseResources: resources({ deleteClass }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const response = await app.inject({
      method: 'DELETE',
      url: '/classes/00000000-0000-4000-8000-0000000000c1',
      headers: { authorization: 'Bearer valid-access-token' },
    });

    expect(response.statusCode).toBe(204);
    expect(deleteClass).toHaveBeenCalledWith('valid-access-token', '00000000-0000-4000-8000-0000000000c1');
  });

  it('returns 404 deleting a class that does not exist', async () => {
    const deleteClass = vi.fn().mockResolvedValue(false);
    app = await buildTestApp(
      {},
      { supabaseResources: resources({ deleteClass }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const response = await app.inject({
      method: 'DELETE',
      url: '/classes/00000000-0000-4000-8000-0000000000c1',
      headers: { authorization: 'Bearer valid-access-token' },
    });

    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
  });

  it.each([
    [{ weekdays: [8] }, 'weekdays', 'distinct weekday numbers'],
    [{ weekdays: [1, 1] }, 'weekdays', 'distinct weekday numbers'],
    [{ startTime: 'private-invalid-value' }, 'startTime', '08:00'],
    [{ endTime: '24:00' }, 'endTime', '09:15'],
    [{ isOnline: 'private-invalid-value' }, 'isOnline', 'true or false'],
  ])('names the invalid field in class write requests (%j)', async (payload, field, hint) => {
    const createClass = vi.fn();
    const updateClass = vi.fn();
    app = await buildTestApp(
      {},
      { supabaseResources: resources({ createClass, updateClass }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
    );

    const headers = { authorization: 'Bearer valid-access-token' };
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/classes', headers, payload: { ...createBody, ...payload } }),
      app.inject({ method: 'PATCH', url: `/classes/${classRecord().id}`, headers, payload }),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({
        error: { code: 'VALIDATION_ERROR', message: expect.stringContaining('Invalid `' + field + '`.') as unknown },
      });
      expect(response.body).toContain(hint);
      expect(response.body).not.toContain('private-invalid-value');
    }
    expect(createClass).not.toHaveBeenCalled();
    expect(updateClass).not.toHaveBeenCalled();
  });

  it('names a missing required field and an invalid PATCH path parameter', async () => {
    app = await buildTestApp({}, { supabaseResources: resources(), authVerifier: verifiedVerifier() });
    const headers = { authorization: 'Bearer valid-access-token' };
    const responses = await Promise.all([
      app.inject({ method: 'POST', url: '/classes', headers, payload: {} }),
      app.inject({ method: 'PATCH', url: '/classes/private-invalid-id', headers, payload: { room: '3-3' } }),
    ]);

    expect(responses.map(({ statusCode }) => statusCode)).toEqual([422, 422]);
    expect(responses[0].json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', message: 'Missing required field `courseCode`.' },
    });
    expect(responses[1].json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid `classId`. Use a valid UUID.' },
    });
  });

  it('does not echo unknown property names in validation messages', async () => {
    app = await buildTestApp({}, { supabaseResources: resources(), authVerifier: verifiedVerifier() });
    const response = await app.inject({
      method: 'POST',
      url: '/classes',
      headers: { authorization: 'Bearer valid-access-token' },
      payload: { ...createBody, 'private-unknown-field': 1 },
    });

    expect(response.statusCode).toBe(422);
    expect(response.json()).toMatchObject({
      error: { code: 'VALIDATION_ERROR', message: 'Invalid request body. Send an object containing only supported class fields.' },
    });
    expect(response.body).not.toContain('private-unknown-field');
  });

  describe('schedule conflicts', () => {
    const auth = { authorization: 'Bearer valid-access-token' };
    const classUrl = `/classes/${classRecord().id}`;
    const vecBuilding = building({ latitude: 33.783, longitude: -118.112 });
    // CECS 274 on Tu/Th 16:00-17:50, already on the schedule.
    const cecs274 = classRecord({
      id: '00000000-0000-4000-8000-0000000000c2',
      courseCode: 'CECS 274',
      weekdays: [2, 4],
      startTime: '16:00:00',
      endTime: '17:50:00',
    });
    const conflictingBody = { ...createBody, courseCode: 'CECS 323', weekdays: [2], startTime: '16:00', endTime: '18:45' };

    it('rejects a conflicting class with 409, lists the conflicts, and saves nothing', async () => {
      const createClass = vi.fn();
      const findBuildingByCode = vi.fn().mockResolvedValue(vecBuilding);
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses: vi.fn().mockResolvedValue([cecs274]), createClass, findBuildingByCode }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: conflictingBody });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: {
          code: 'CLASS_TIME_CONFLICT',
          message: 'This class conflicts with CECS 274 on Tu (4:00 PM-5:50 PM).',
          requestId: anyString,
          conflicts: [
            {
              existingClassId: cecs274.id,
              existingCourse: 'CECS 274',
              day: 'Tu',
              newTime: '4:00 PM-6:45 PM',
              existingTime: '4:00 PM-5:50 PM',
              location: 'Vivian Engineering Center 3-3',
            },
          ],
        },
      });
      expect(createClass).not.toHaveBeenCalled();
      expect(findBuildingByCode).not.toHaveBeenCalled();
    });

    it('rejects adding the same class twice with 409 DUPLICATE_CLASS', async () => {
      const createClass = vi.fn();
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses: vi.fn().mockResolvedValue([cecs274]), createClass }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({
        method: 'POST',
        url: '/classes',
        headers: auth,
        payload: { ...createBody, courseCode: 'cecs 274', weekdays: [4, 2], startTime: '16:00', endTime: '17:50' },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toEqual({
        error: {
          code: 'DUPLICATE_CLASS',
          message: 'This class is already on your schedule.',
          requestId: anyString,
          existingClassId: cecs274.id,
        },
      });
      expect(createClass).not.toHaveBeenCalled();
    });

    it.each([
      ['a back-to-back class', { weekdays: [2], startTime: '17:50', endTime: '18:40' }],
      ['the same time on other weekdays', { weekdays: [1, 3], startTime: '16:00', endTime: '17:50' }],
      ['an asynchronous class with no weekdays', { weekdays: [], startTime: '16:00', endTime: '17:50' }],
    ])('accepts %s', async (_label, schedule) => {
      const createClass = vi.fn().mockResolvedValue(classRecord());
      app = await buildTestApp({}, {
        supabaseResources: resources({
          listClasses: vi.fn().mockResolvedValue([cecs274]),
          createClass,
          findBuildingByCode: vi.fn().mockResolvedValue(vecBuilding),
        }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...createBody, ...schedule } });

      expect(response.statusCode).toBe(201);
      expect(createClass).toHaveBeenCalledOnce();
    });

    it('maps a concurrent-add conflict caught by the database trigger to the same 409', async () => {
      // The service check sees an empty schedule, then a concurrent request
      // commits CECS 274 first and the trigger rejects this insert.
      const listClasses = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([cecs274]);
      const createClass = vi.fn().mockRejectedValue({ code: '23P01', message: 'class time conflict' });
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses, createClass, findBuildingByCode: vi.fn().mockResolvedValue(vecBuilding) }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: conflictingBody });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: {
          code: 'CLASS_TIME_CONFLICT',
          message: 'This class conflicts with CECS 274 on Tu (4:00 PM-5:50 PM).',
          conflicts: [{ existingClassId: cecs274.id, day: 'Tu' }],
        },
      });
      expect(response.body).not.toContain('class time conflict');
    });

    it('returns an actionable 409 when the raced conflict is no longer listed', async () => {
      app = await buildTestApp({}, {
        supabaseResources: resources({
          createClass: vi.fn().mockRejectedValue({ code: '23P01', message: 'class time conflict' }),
          findBuildingByCode: vi.fn().mockResolvedValue(vecBuilding),
        }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: conflictingBody });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: {
          code: 'CLASS_TIME_CONFLICT',
          message: 'This class conflicts with an existing class. Refresh your schedule and try a different time.',
          conflicts: [],
        },
      });
    });

    it('still returns a generic 502 for other storage failures', async () => {
      app = await buildTestApp({}, {
        supabaseResources: resources({
          createClass: vi.fn().mockRejectedValue({ code: '23505', message: 'duplicate key' }),
          findBuildingByCode: vi.fn().mockResolvedValue(vecBuilding),
        }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: createBody });

      expect(response.statusCode).toBe(502);
      expect(response.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId: anyString } });
    });

    it('rejects a PATCH that moves a class onto another class and does not write', async () => {
      const updateClass = vi.fn();
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses: vi.fn().mockResolvedValue([classRecord(), cecs274]), updateClass }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({
        method: 'PATCH',
        url: classUrl,
        headers: auth,
        payload: { weekdays: [4], startTime: '17:00', endTime: '18:00' },
      });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: {
          code: 'CLASS_TIME_CONFLICT',
          message: 'This class conflicts with CECS 274 on Th (4:00 PM-5:50 PM).',
          conflicts: [{ existingCourse: 'CECS 274', day: 'Th' }],
        },
      });
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('does not conflict a PATCHed class with its own stored schedule', async () => {
      const updateClass = vi.fn().mockResolvedValue(classRecord({ endTime: '12:30' }));
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses: vi.fn().mockResolvedValue([classRecord()]), updateClass }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { endTime: '12:30' } });

      expect(response.statusCode).toBe(200);
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', classRecord().id, { endTime: '12:30' });
    });

    it('validates a PATCHed time against the stored value of the other end', async () => {
      const updateClass = vi.fn();
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses: vi.fn().mockResolvedValue([classRecord()]), updateClass }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      // Stored class runs 11:00-12:15; moving only the start past the end is invalid.
      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { startTime: '13:00' } });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('returns 404 for a schedule PATCH on a class that is not on the schedule', async () => {
      const updateClass = vi.fn();
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses: vi.fn().mockResolvedValue([cecs274]), updateClass }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { weekdays: [1] } });

      expect(response.statusCode).toBe(404);
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('skips the schedule lookup for a PATCH that does not touch the schedule', async () => {
      const listClasses = vi.fn();
      app = await buildTestApp({}, {
        supabaseResources: resources({ listClasses }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { room: '1-1' } });

      expect(response.statusCode).toBe(200);
      expect(listClasses).not.toHaveBeenCalled();
    });
  });

  describe('time formats', () => {
    const auth = { authorization: 'Bearer valid-access-token' };
    const classUrl = `/classes/${classRecord().id}`;
    const untimedBody = {
      courseCode: createBody.courseCode,
      courseName: createBody.courseName,
      building: createBody.building,
      room: createBody.room,
      weekdays: createBody.weekdays,
    };

    function createApp(overrides: Partial<SupabaseResources> = {}) {
      return buildTestApp({}, {
        supabaseResources: resources({
          findBuildingByCode: vi.fn().mockResolvedValue(building({ latitude: 33.783, longitude: -118.112 })),
          ...overrides,
        }),
        externalPlaces: noExternal(),
        authVerifier: verifiedVerifier(),
      });
    }

    it.each([
      ['a CSULB range in time', { time: '4-6:45PM' }, '16:00', '18:45'],
      ['AM/PM startTime and endTime', { startTime: '4:00 PM', endTime: '6:45pm' }, '16:00', '18:45'],
      ['24-hour startTime and endTime', { startTime: '16:00', endTime: '18:45' }, '16:00', '18:45'],
      ['the earliest start and shortest duration', { time: '6-6:25AM' }, '06:00', '06:25'],
      ['the longest duration', { startTime: '06:00', endTime: '16:00' }, '06:00', '16:00'],
      ['an off-grid meeting ending at 11:59 PM', { startTime: '23:09', endTime: '23:59' }, '23:09', '23:59'],
    ])('stores %s as 24-hour times', async (_label, times, startTime, endTime) => {
      const createClass = vi.fn().mockResolvedValue(classRecord());
      app = await createApp({ createClass });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...untimedBody, ...times } });

      expect(response.statusCode).toBe(201);
      expect(createClass).toHaveBeenCalledWith(
        'valid-access-token',
        verifiedUser.id,
        expect.objectContaining({ startTime, endTime }),
      );
      expect(createClass.mock.calls[0]?.[2]).not.toHaveProperty('time');
    });

    it('checks conflicts on the normalized times', async () => {
      const createClass = vi.fn();
      const cecs274 = classRecord({ id: '00000000-0000-4000-8000-0000000000c2', courseCode: 'CECS 274', weekdays: [1, 3, 5], startTime: '11:00:00', endTime: '11:50:00' });
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([cecs274]), createClass });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...untimedBody, time: '11-12:15PM' } });

      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({
        error: {
          code: 'CLASS_TIME_CONFLICT',
          message: 'This class conflicts with CECS 274 on M, W, F (11:00 AM-11:50 AM).',
          conflicts: ['M', 'W', 'F'].map((day) =>
            expect.objectContaining({ day, newTime: '11:00 AM-12:15 PM', existingTime: '11:00 AM-11:50 AM' }) as unknown),
        },
      });
      expect(createClass).not.toHaveBeenCalled();
    });

    it.each([
      ['time combined with startTime', { time: '4-6:45PM', startTime: '16:00' }, 'not both'],
      ['no time at all', {}, 'Send `time`, or both'],
      ['only startTime', { startTime: '4PM' }, 'Send `time`, or both'],
      ['NA/NA', { time: 'NA/NA' }, 'NA/NA'],
      ['an ambiguous range with no AM/PM', { time: '8-8:50' }, 'not a recognized'],
      ['a range that ends before it starts', { time: '3PM-1PM' }, 'not a recognized'],
      ['an AM/PM end before its start', { startTime: '4 PM', endTime: '3 PM' }, 'End time must be later'],
      ['a start before 6 AM', { time: '5:59-7AM' }, 'Class start time must be 6:00 AM or later.'],
      ['a 24-minute duration', { time: '6-6:24AM' }, 'A class must be at least 25 minutes long.'],
      ['a 601-minute duration', { startTime: '06:00', endTime: '16:01' }, 'A class cannot be longer than 10 hours.'],
    ])('returns 422 for %s', async (_label, times, message) => {
      const createClass = vi.fn();
      app = await createApp({ createClass });

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...untimedBody, ...times } });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      expect(response.json()).toMatchObject({ error: { message: expect.stringContaining(message) as unknown } });
      expect(createClass).not.toHaveBeenCalled();
    });

    it('PATCHes with a CSULB range, writing both normalized times', async () => {
      const updateClass = vi.fn().mockResolvedValue(classRecord());
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([classRecord()]), updateClass });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { time: '12:30-3:15PM' } });

      expect(response.statusCode).toBe(200);
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', classRecord().id, { startTime: '12:30', endTime: '15:15' });
    });

    it.each([
      [{ endTime: '9:00 PM' }, { endTime: '21:00' }],
      [{ startTime: '11:25 AM' }, { startTime: '11:25' }],
    ])('PATCHes a single AM/PM time against the stored other end (%j)', async (payload, values) => {
      const updateClass = vi.fn().mockResolvedValue(classRecord());
      const stored = classRecord({ startTime: '11:00:00', endTime: '12:15:00' });
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([stored]), updateClass });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload });

      expect(response.statusCode).toBe(200);
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', stored.id, values);
    });

    it.each([
      [{ startTime: '05:59' }, 'Class start time must be 6:00 AM or later.'],
      [{ startTime: '11:51' }, 'A class must be at least 25 minutes long.'],
      [{ endTime: '11:24' }, 'A class must be at least 25 minutes long.'],
      [{ endTime: '21:01' }, 'A class cannot be longer than 10 hours.'],
      [{ time: '6-6:24AM' }, 'A class must be at least 25 minutes long.'],
    ])('rejects a PATCH with invalid merged times (%j)', async (payload, message) => {
      const updateClass = vi.fn();
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([classRecord()]), updateClass });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR', message } });
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('allows renaming a legacy early class without changing its time', async () => {
      const stored = classRecord({ startTime: '05:00:00', endTime: '05:45:00' });
      const updateClass = vi.fn().mockResolvedValue(stored);
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([stored]), updateClass });
      const payload = { courseCode: 'CECS 492', courseName: 'Capstone' };

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload });

      expect(response.statusCode).toBe(200);
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', stored.id, payload);
    });

    it('allows renaming a legacy class when the unchanged schedule is sent back', async () => {
      const stored = classRecord({ startTime: '05:00:00', endTime: '05:45:00' });
      const updateClass = vi.fn().mockResolvedValue(stored);
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([stored]), updateClass });
      const payload = { courseName: 'Capstone', weekdays: stored.weekdays, startTime: '05:00', endTime: '05:45' };

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload });

      expect(response.statusCode).toBe(200);
    });

    it('rejects a weekday change on a legacy early class with a displayable 422', async () => {
      const stored = classRecord({ startTime: '05:00:00', endTime: '05:45:00' });
      const updateClass = vi.fn();
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([stored]), updateClass });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { weekdays: [5] } });

      expect(response.statusCode).toBe(422);
      expect(response.json()).toMatchObject({ error: { message: 'Class start time must be 6:00 AM or later.' } });
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('turns a database check violation into a 422', async () => {
      const updateClass = vi.fn().mockRejectedValue({ code: '23514' });
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([classRecord()]), updateClass });

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { endTime: '9:00 PM' } });

      expect(response.statusCode).toBe(422);
    });

    it('returns stored times in 24-hour form', async () => {
      app = await createApp({ listClasses: vi.fn().mockResolvedValue([classRecord({ startTime: '16:00:00', endTime: '18:45:00' })]) });

      const response = await app.inject({ method: 'GET', url: '/classes', headers: auth });

      expect(response.json()).toMatchObject({ classes: [{ startTime: '16:00:00', endTime: '18:45:00' }] });
    });
  });

  describe('online classes', () => {
    const auth = { authorization: 'Bearer valid-access-token' };
    const classUrl = `/classes/${classRecord().id}`;
    const withoutBuilding = {
      courseCode: createBody.courseCode,
      courseName: createBody.courseName,
      room: createBody.room,
      weekdays: createBody.weekdays,
      startTime: createBody.startTime,
      endTime: createBody.endTime,
    };
    const onlineRecord = (overrides: Partial<ClassRecord> = {}) =>
      classRecord({ isOnline: true, building: '', room: '', latitude: null, longitude: null, ...overrides });

    it('creates an online class without a building, skipping resolution', async () => {
      const createClass = vi.fn().mockResolvedValue(onlineRecord());
      const findBuildingByCode = vi.fn();
      const searchExternalPlaces = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ createClass, findBuildingByCode }),
          externalPlaces: { searchExternalPlaces },
          authVerifier: verifiedVerifier(),
        },
      );

      const responses = await Promise.all([
        app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...withoutBuilding, isOnline: true } }),
        app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...createBody, building: '', isOnline: true } }),
      ]);

      for (const response of responses) {
        expect(response.statusCode).toBe(201);
        expect(response.json()).toMatchObject({ class: { isOnline: true, building: '' } });
      }
      expect(findBuildingByCode).not.toHaveBeenCalled();
      expect(searchExternalPlaces).not.toHaveBeenCalled();
      expect(createClass).toHaveBeenCalledWith(
        'valid-access-token',
        verifiedUser.id,
        expect.objectContaining({ isOnline: true, building: '', latitude: null, longitude: null }),
      );
    });

    it('stores an online class building as sent, without resolving it', async () => {
      const createClass = vi.fn().mockResolvedValue(onlineRecord({ building: 'Zoom' }));
      const findBuildingByCode = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ createClass, findBuildingByCode }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({
        method: 'POST', url: '/classes', headers: auth, payload: { ...createBody, building: ' Zoom ', isOnline: true },
      });

      expect(response.statusCode).toBe(201);
      expect(findBuildingByCode).not.toHaveBeenCalled();
      expect(createClass).toHaveBeenCalledWith(
        'valid-access-token',
        verifiedUser.id,
        expect.objectContaining({ building: 'Zoom', latitude: null, longitude: null }),
      );
    });

    it('rejects an in-person class without a building with 422', async () => {
      const createClass = vi.fn();
      app = await buildTestApp(
        {},
        { supabaseResources: resources({ createClass }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
      );

      const responses = await Promise.all([
        app.inject({ method: 'POST', url: '/classes', headers: auth, payload: withoutBuilding }),
        app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...createBody, building: '   ' } }),
        app.inject({ method: 'POST', url: '/classes', headers: auth, payload: { ...createBody, isOnline: false, building: '' } }),
      ]);

      for (const response of responses) {
        expect(response.statusCode).toBe(422);
        expect(response.json()).toMatchObject({ error: { code: 'VALIDATION_ERROR' } });
      }
      expect(createClass).not.toHaveBeenCalled();
    });

    it('defaults isOnline to false on create', async () => {
      const createClass = vi.fn().mockResolvedValue(classRecord());
      const findBuildingByCode = vi.fn().mockResolvedValue(building({ latitude: 33.783, longitude: -118.112 }));
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ createClass, findBuildingByCode }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'POST', url: '/classes', headers: auth, payload: createBody });

      expect(response.statusCode).toBe(201);
      expect(response.json()).toMatchObject({ class: { isOnline: false } });
      expect(createClass).toHaveBeenCalledWith(
        'valid-access-token',
        verifiedUser.id,
        expect.objectContaining({ isOnline: false }),
      );
    });

    it('lists isOnline for every class', async () => {
      const listClasses = vi.fn().mockResolvedValue([
        classRecord(),
        onlineRecord({ id: '00000000-0000-4000-8000-0000000000c2' }),
      ]);
      app = await buildTestApp(
        {},
        { supabaseResources: resources({ listClasses }), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
      );

      const response = await app.inject({ method: 'GET', url: '/classes', headers: auth });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ classes: [{ isOnline: false }, { isOnline: true, building: '' }] });
    });

    it('clears coordinates when PATCH switches a class online, without resolving or listing', async () => {
      const updateClass = vi.fn().mockResolvedValue(onlineRecord({ building: 'Vivian Engineering Center' }));
      const listClasses = vi.fn();
      const findBuildingByCode = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ updateClass, listClasses, findBuildingByCode }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { isOnline: true } });

      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ class: { isOnline: true } });
      expect(listClasses).not.toHaveBeenCalled();
      expect(findBuildingByCode).not.toHaveBeenCalled();
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', classRecord().id, {
        isOnline: true,
        latitude: null,
        longitude: null,
      });
    });

    it('resolves the stored building when PATCH switches an online class in person', async () => {
      const updateClass = vi.fn().mockResolvedValue(classRecord());
      const listClasses = vi.fn().mockResolvedValue([onlineRecord({ building: 'VEC' })]);
      const findBuildingByCode = vi.fn().mockResolvedValue(building({ latitude: 33.783, longitude: -118.112 }));
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ updateClass, listClasses, findBuildingByCode }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { isOnline: false } });

      expect(response.statusCode).toBe(200);
      expect(findBuildingByCode).toHaveBeenCalledWith('VEC');
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', classRecord().id, {
        isOnline: false,
        building: 'Vivian Engineering Center',
        latitude: 33.783,
        longitude: -118.112,
      });
    });

    it('prefers the sent building when PATCH switches an online class in person', async () => {
      const updateClass = vi.fn().mockResolvedValue(classRecord());
      const listClasses = vi.fn().mockResolvedValue([onlineRecord()]);
      const findBuildingByCode = vi.fn().mockResolvedValue(building({ latitude: 33.783, longitude: -118.112 }));
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ updateClass, listClasses, findBuildingByCode }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({
        method: 'PATCH', url: classUrl, headers: auth, payload: { isOnline: false, building: 'vec' },
      });

      expect(response.statusCode).toBe(200);
      expect(findBuildingByCode).toHaveBeenCalledWith('VEC');
      expect(updateClass).toHaveBeenCalledWith(
        'valid-access-token',
        classRecord().id,
        expect.objectContaining({ isOnline: false, building: 'Vivian Engineering Center', latitude: 33.783 }),
      );
    });

    it('rejects switching an online class in person when no building is known', async () => {
      const updateClass = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ updateClass, listClasses: vi.fn().mockResolvedValue([onlineRecord()]) }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { isOnline: false } });

      expect(response.statusCode).toBe(422);
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('stores a new building on an online class without resolving it', async () => {
      const updateClass = vi.fn().mockResolvedValue(onlineRecord({ building: 'Zoom' }));
      const findBuildingByCode = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({
            updateClass,
            findBuildingByCode,
            listClasses: vi.fn().mockResolvedValue([onlineRecord()]),
          }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { building: 'Zoom' } });

      expect(response.statusCode).toBe(200);
      expect(findBuildingByCode).not.toHaveBeenCalled();
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', classRecord().id, {
        building: 'Zoom',
        latitude: null,
        longitude: null,
      });
    });

    it('rejects clearing the building of an in-person class', async () => {
      const updateClass = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({ updateClass, listClasses: vi.fn().mockResolvedValue([classRecord()]) }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { building: '' } });

      expect(response.statusCode).toBe(422);
      expect(updateClass).not.toHaveBeenCalled();
    });

    it('leaves the location alone when PATCH keeps an in-person class in person', async () => {
      const updateClass = vi.fn().mockResolvedValue(classRecord());
      const findBuildingByCode = vi.fn();
      app = await buildTestApp(
        {},
        {
          supabaseResources: resources({
            updateClass,
            findBuildingByCode,
            listClasses: vi.fn().mockResolvedValue([classRecord()]),
          }),
          externalPlaces: noExternal(),
          authVerifier: verifiedVerifier(),
        },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { isOnline: false } });

      expect(response.statusCode).toBe(200);
      expect(findBuildingByCode).not.toHaveBeenCalled();
      expect(updateClass).toHaveBeenCalledWith('valid-access-token', classRecord().id, { isOnline: false });
    });

    it('returns 404 when switching an unknown class in person', async () => {
      app = await buildTestApp(
        {},
        { supabaseResources: resources(), externalPlaces: noExternal(), authVerifier: verifiedVerifier() },
      );

      const response = await app.inject({ method: 'PATCH', url: classUrl, headers: auth, payload: { isOnline: false } });

      expect(response.statusCode).toBe(404);
    });
  });
});
