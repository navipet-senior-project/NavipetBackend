import type { SupabaseResources } from '../../plugins/supabase.js';
import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import type { CampusDestinationRecord, ExternalPlacesGateway } from '../campus/campus.types.js';
import { createOutdoorFallbackResolver } from '../campus/outdoor-fallback.js';
import { findClassConflicts, findDuplicateClass, secondsFromMidnight, type ClassConflict, type ClassSchedule } from './class-conflicts.js';
import { classTimeError, parseClockTime, parseCsulbTimeRange } from './class-times.js';
import type {
  ClassRecord,
  ClassTimeRequest,
  CreateClassInput,
  CreateClassRequest,
  UpdateClassInput,
  UpdateClassRequest,
} from './classes.types.js';

/** Raised by the `classes_prevent_time_conflict` trigger (exclusion_violation). */
const TIME_CONFLICT_SQLSTATE = '23P01';
const CHECK_VIOLATION_SQLSTATE = '23514';

function validateClassTimes(startTime: string, endTime: string): void {
  const message = classTimeError(startTime, endTime);
  if (message !== undefined) throw invalidTime(message);
}

function invalidTime(message: string): AppError {
  return new AppError({ code: ErrorCode.VALIDATION_ERROR, statusCode: 422, message });
}

function clockTime(value: string, field: 'startTime' | 'endTime'): string {
  const parsed = parseClockTime(value);
  if (parsed === null) throw invalidTime(`\`${field}\` is not a recognized time.`);
  return parsed;
}

/**
 * Normalizes whichever time form the client sent to 24-hour start/end.
 * Omitted fields stay omitted, so a partial update only touches what it sent.
 */
function normalizeTimes(request: ClassTimeRequest): { startTime?: string; endTime?: string } {
  if (request.time === undefined) {
    return {
      ...(request.startTime === undefined ? {} : { startTime: clockTime(request.startTime, 'startTime') }),
      ...(request.endTime === undefined ? {} : { endTime: clockTime(request.endTime, 'endTime') }),
    };
  }
  if (request.startTime !== undefined || request.endTime !== undefined) {
    throw invalidTime('Send either `time` or `startTime`/`endTime`, not both.');
  }
  const range = parseCsulbTimeRange(request.time);
  if (range === null) throw invalidTime('`time` is not a recognized or unambiguous time range.');
  if (range.kind === 'unscheduled') {
    throw invalidTime('Classes without a scheduled meeting time (NA/NA) are not supported.');
  }
  return { startTime: range.startTime, endTime: range.endTime };
}

function toCreateInput(request: CreateClassRequest): CreateClassInput {
  const { startTime, endTime } = normalizeTimes(request);
  if (startTime === undefined || endTime === undefined) {
    throw invalidTime('Send `time`, or both `startTime` and `endTime`.');
  }
  return {
    courseCode: request.courseCode,
    courseName: request.courseName,
    building: request.building ?? '',
    ...(request.room === undefined ? {} : { room: request.room }),
    weekdays: request.weekdays,
    startTime,
    endTime,
    isOnline: request.isOnline ?? false,
  };
}

function toUpdateInput(request: UpdateClassRequest): UpdateClassInput {
  return {
    ...(request.courseCode === undefined ? {} : { courseCode: request.courseCode }),
    ...(request.courseName === undefined ? {} : { courseName: request.courseName }),
    ...(request.building === undefined ? {} : { building: request.building }),
    ...(request.room === undefined ? {} : { room: request.room }),
    ...(request.weekdays === undefined ? {} : { weekdays: request.weekdays }),
    ...(request.isOnline === undefined ? {} : { isOnline: request.isOnline }),
    ...normalizeTimes(request),
  };
}

interface ClassLocation {
  building: string;
  latitude: number | null;
  longitude: number | null;
}

function coordinatePair(building: CampusDestinationRecord): { latitude: number; longitude: number } | null {
  const latitude = building.outdoorDestinationLatitude ?? building.latitude;
  const longitude = building.outdoorDestinationLongitude ?? building.longitude;
  return latitude !== null && longitude !== null
    ? { latitude, longitude }
    : null;
}

async function resolveCsulbBuilding(
  gateway: SupabaseResources,
  query: string,
): Promise<CampusDestinationRecord | undefined> {
  const codeBuilding = await gateway.findBuildingByCode(query.toLocaleUpperCase('en-US'));
  const results = codeBuilding === null ? await gateway.searchDestinations(query, 20) : [];
  const buildings = codeBuilding === null
    ? results.filter((result) => result.type === 'building')
    : [codeBuilding];
  const normalized = query.toLocaleLowerCase('en-US');
  return buildings.find((result) =>
    result.name.toLocaleLowerCase('en-US') === normalized ||
    result.code?.toLocaleLowerCase('en-US') === normalized ||
    result.buildingCode?.toLocaleLowerCase('en-US') === normalized,
  ) ?? (buildings.length === 1 ? buildings[0] : undefined);
}

async function resolveBuilding(
  gateway: SupabaseResources,
  externalPlaces: ExternalPlacesGateway,
  buildingInput: string,
): Promise<{ name: string; coordinates: { latitude: number; longitude: number } }> {
  const query = buildingInput.trim();
  const building = await resolveCsulbBuilding(gateway, query);
  if (building !== undefined) {
    const outdoorFallback = createOutdoorFallbackResolver(externalPlaces);
    const coordinates = coordinatePair(building) ?? (await outdoorFallback.resolve(building));
    if (coordinates === null) {
      throw new AppError({ code: ErrorCode.UPSTREAM_ERROR, statusCode: 502, message: 'CSULB building has no coordinates.' });
    }
    return { name: building.name, coordinates };
  }

  // Not a known CSULB building: the client may have supplied a plain address
  // (e.g. an internship site or another campus), so fall back to Mapbox
  // forward geocoding the same way the recent-searches/campus autocomplete does.
  const [external] = await externalPlaces.searchExternalPlaces(query, 1);
  if (external === undefined) {
    throw new AppError({ code: ErrorCode.NOT_FOUND, statusCode: 404, message: 'Building or address not found.' });
  }
  return { name: external.name, coordinates: { latitude: external.latitude, longitude: external.longitude } };
}

function sqlState(cause: unknown): unknown {
  return typeof cause === 'object' && cause !== null && 'code' in cause ? cause.code : undefined;
}

function assertSchedulable(schedule: ClassSchedule, existing: readonly ClassRecord[], ignoreClassId?: string): void {
  const duplicate = findDuplicateClass(schedule, existing, ignoreClassId);
  if (duplicate !== undefined) {
    throw new AppError({
      code: ErrorCode.DUPLICATE_CLASS,
      statusCode: 409,
      message: 'This class is already on your schedule.',
      details: { existingClassId: duplicate.id },
    });
  }
  const conflicts = findClassConflicts(schedule, existing, ignoreClassId);
  if (conflicts.length > 0) throw timeConflictError(conflicts);
}

function timeConflictError(conflicts: ClassConflict[], cause?: unknown): AppError {
  const courses = new Map<string, { course: string; days: string[]; time: string }>();
  for (const conflict of conflicts) {
    const existing = courses.get(conflict.existingClassId);
    if (existing === undefined) {
      courses.set(conflict.existingClassId, {
        course: conflict.existingCourse,
        days: [conflict.day],
        time: conflict.existingTime,
      });
    } else {
      existing.days.push(conflict.day);
    }
  }
  const meetings = [...courses.values()].map(({ course, days, time }) =>
    `${course} on ${days.join(', ')} (${time})`);
  return new AppError({
    code: ErrorCode.CLASS_TIME_CONFLICT,
    statusCode: 409,
    message: meetings.length === 0
      ? 'This class conflicts with an existing class. Refresh your schedule and try a different time.'
      : `This class conflicts with ${meetings.join(' and ')}.`,
    details: { conflicts },
    ...(cause === undefined ? {} : { cause }),
  });
}

export function createClassesService(gateway: SupabaseResources, externalPlaces: ExternalPlacesGateway) {
  /**
   * The service check produces the detailed 409. The database trigger is the
   * race-proof backstop: two concurrent requests can both pass the service
   * check, but the trigger serializes them per user and rejects the loser.
   */
  async function persistOrExplainConflict<T>(
    accessToken: string,
    schedule: ClassSchedule,
    ignoreClassId: string | undefined,
    write: () => Promise<T>,
  ): Promise<T> {
    try {
      return await write();
    } catch (cause) {
      if (sqlState(cause) === CHECK_VIOLATION_SQLSTATE) {
        throw invalidTime('This class could not be saved with these values. Refresh your schedule and try again.');
      }
      if (sqlState(cause) !== TIME_CONFLICT_SQLSTATE) throw cause;
      const current = await gateway.listClasses(accessToken);
      throw timeConflictError(findClassConflicts(schedule, current, ignoreClassId), cause);
    }
  }

  /**
   * An online class has no physical location: its `building` is stored as
   * sent (possibly empty) and never resolved, and its coordinates are null.
   * An in-person class needs a non-empty `building`, resolved to a canonical
   * name plus coordinates.
   */
  async function resolveLocation(isOnline: boolean, buildingInput: string): Promise<ClassLocation> {
    const building = buildingInput.trim();
    if (isOnline) return { building, latitude: null, longitude: null };
    if (building === '') {
      throw new AppError({
        code: ErrorCode.VALIDATION_ERROR,
        statusCode: 422,
        message: 'In-person classes require a `building`.',
      });
    }
    const resolved = await resolveBuilding(gateway, externalPlaces, building);
    return { building: resolved.name, ...resolved.coordinates };
  }

  /**
   * The location fields a partial update writes, or undefined when it leaves
   * the location alone. `stored` is required whenever the update does not
   * itself set `isOnline: true`.
   */
  async function updatedLocation(
    input: UpdateClassInput,
    stored: ClassRecord | undefined,
  ): Promise<Partial<ClassLocation> | undefined> {
    if (input.isOnline === undefined && input.building === undefined) return undefined;
    const isOnline = input.isOnline ?? stored?.isOnline ?? false;
    if (isOnline) {
      return {
        ...(input.building === undefined ? {} : { building: input.building.trim() }),
        latitude: null,
        longitude: null,
      };
    }
    // Staying in person with no new building: the stored location stands.
    if (input.building === undefined && stored?.isOnline === false) return undefined;
    return resolveLocation(false, input.building ?? stored?.building ?? '');
  }

  return {
    list: (accessToken: string) => gateway.listClasses(accessToken),
    create: async (accessToken: string, userId: string, request: CreateClassRequest) => {
      const input = toCreateInput(request);
      validateClassTimes(input.startTime, input.endTime);
      assertSchedulable(input, await gateway.listClasses(accessToken));
      const location = await resolveLocation(input.isOnline === true, input.building);
      return persistOrExplainConflict(accessToken, input, undefined, () =>
        gateway.createClass(accessToken, userId, { ...input, ...location }),
      );
    },
    update: async (accessToken: string, classId: string, request: UpdateClassRequest) => {
      const input = toUpdateInput(request);
      const touchesSchedule = input.startTime !== undefined || input.endTime !== undefined || input.courseCode !== undefined || input.weekdays !== undefined;
      const touchesLocation = input.isOnline !== undefined || input.building !== undefined;
      const needsStored = touchesSchedule || (touchesLocation && input.isOnline !== true);
      const existing = needsStored ? await gateway.listClasses(accessToken) : [];
      const stored = existing.find((record) => record.id === classId);
      if (needsStored && stored === undefined) return null;
      let schedule: ClassSchedule | undefined;
      if (touchesSchedule && stored !== undefined) {
        schedule = {
          courseCode: input.courseCode ?? stored.courseCode,
          weekdays: input.weekdays ?? stored.weekdays,
          startTime: input.startTime ?? stored.startTime,
          endTime: input.endTime ?? stored.endTime,
        };
        const rescheduled =
          secondsFromMidnight(schedule.startTime) !== secondsFromMidnight(stored.startTime) ||
          secondsFromMidnight(schedule.endTime) !== secondsFromMidnight(stored.endTime) ||
          String(schedule.weekdays) !== String(stored.weekdays);
        if (rescheduled) validateClassTimes(schedule.startTime, schedule.endTime);
        assertSchedulable(schedule, existing, classId);
      }
      const location = await updatedLocation(input, stored);
      const values = location === undefined ? input : { ...input, ...location };
      const write = () => gateway.updateClass(accessToken, classId, values);
      return schedule === undefined ? write() : persistOrExplainConflict(accessToken, schedule, classId, write);
    },
    delete: (accessToken: string, classId: string) => gateway.deleteClass(accessToken, classId),
  };
}

export function mapClassRow(row: Record<string, unknown>): ClassRecord {
  return {
    id: row.id as string,
    courseCode: row.course_code as string,
    courseName: row.course_name as string,
    building: row.building as string,
    room: row.room as string,
    weekdays: row.weekdays as number[],
    startTime: row.start_time as string,
    endTime: row.end_time as string,
    isOnline: row.is_online === true,
    latitude: row.latitude as number | null,
    longitude: row.longitude as number | null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}
