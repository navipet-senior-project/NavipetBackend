import { describe, expect, it } from 'vitest';

import { parseEnv } from '../../src/config/env.js';

const required = {
  SUPABASE_URL: 'https://project-ref.supabase.co',
  SUPABASE_ANON_KEY: 'test-anon-key',
  SUPABASE_JWT_ISSUER: 'https://project-ref.supabase.co/auth/v1',
  SUPABASE_JWT_AUDIENCE: 'authenticated',
};

describe('parseEnv', () => {
  it('allows missing and partial MultiSet credentials and parses a configured pair', () => {
    const absent = parseEnv({ ...required, MULTISET_CLIENT_ID: ' ', MULTISET_CLIENT_SECRET: '' });
    expect(absent.MULTISET_CLIENT_ID).toBeUndefined();
    expect(absent.MULTISET_CLIENT_SECRET).toBeUndefined();
    expect(parseEnv({ ...required, MULTISET_CLIENT_ID: 'test-client' }).MULTISET_CLIENT_ID).toBe('test-client');
    expect(parseEnv({ ...required, MULTISET_CLIENT_ID: 'test-client', MULTISET_CLIENT_SECRET: 'test-secret' })).toMatchObject({
      MULTISET_CLIENT_ID: 'test-client', MULTISET_CLIENT_SECRET: 'test-secret',
    });
  });
  it('applies development defaults and normalizes origins', () => {
    const env = parseEnv({
      ...required,
      CORS_ORIGINS: 'https://app.example.com, http://localhost:5173 ',
    });

    expect(env).toMatchObject({
      NODE_ENV: 'development',
      PORT: 3000,
      HOST: '0.0.0.0',
      LOG_LEVEL: 'info',
      BODY_LIMIT_BYTES: 1_048_576,
      RATE_LIMIT_MAX: 1200,
      RATE_LIMIT_WINDOW: '1 hour',
      DOCS_ENABLED: true,
      CORS_ORIGINS: [
        'https://app.example.com',
        'http://localhost:5173',
      ],
    });
    expect(Object.isFrozen(env)).toBe(true);
    expect(Object.isFrozen(env.CORS_ORIGINS)).toBe(true);
  });

  it('disables docs by default in production', () => {
    expect(parseEnv({ ...required, NODE_ENV: 'production' }).DOCS_ENABLED).toBe(
      false,
    );
  });

  it('honors an explicit docs override', () => {
    expect(
      parseEnv({ ...required, NODE_ENV: 'production', DOCS_ENABLED: 'true' })
        .DOCS_ENABLED,
    ).toBe(true);
  });

  it.each([
    ['http://localhost:1', '1ms'],
    ['https://project-ref.supabase.co:65535/path?region=west', '.5 seconds'],
  ])(
    'accepts HTTP URL and rate-window boundaries %s and %s',
    (supabaseUrl, rateLimitWindow) => {
      const env = parseEnv({
        ...required,
        SUPABASE_URL: supabaseUrl,
        RATE_LIMIT_WINDOW: rateLimitWindow,
      });

      expect(env.SUPABASE_URL).toBe(supabaseUrl);
      expect(env.RATE_LIMIT_WINDOW).toBe(rateLimitWindow);
    },
  );

  it.each([
    ['SUPABASE_URL', 'https://?broken'],
    ['SUPABASE_JWT_ISSUER', 'http://#missing-host'],
    ['MULTISET_API_BASE_URL', 'https://example.com:65536'],
    ['CORS_ORIGINS', 'https://valid.example,https://?broken'],
  ])('rejects semantically invalid HTTP URL in %s', (key, value) => {
    expect(() => parseEnv({ ...required, [key]: value })).toThrow(
      'Invalid environment configuration',
    );
  });

  it.each(['bananas', '0ms', '-1 second', '1 fortnight'])(
    'rejects invalid rate-limit window %s',
    (value) => {
      expect(() => parseEnv({ ...required, RATE_LIMIT_WINDOW: value })).toThrow(
        'Invalid environment configuration',
      );
    },
  );

  it.each([
    ['PORT', '0'],
    ['PORT', '65536'],
    ['BODY_LIMIT_BYTES', 'abc'],
    ['RATE_LIMIT_MAX', '-1'],
    ['DOCS_ENABLED', 'sometimes'],
    ['SUPABASE_URL', 'ftp://project-ref.invalid'],
    ['SUPABASE_JWT_ISSUER', 'not-a-url'],
    ['CORS_ORIGINS', 'javascript:alert(1)'],
  ])('rejects invalid %s', (key, value) => {
    expect(() => parseEnv({ ...required, [key]: value })).toThrow(
      'Invalid environment configuration',
    );
  });

  it('defaults the auth rate-limit variables when unset', () => {
    const env = parseEnv(required);

    expect(env.AUTH_LOGIN_RATE_LIMIT_MAX).toBe(250);
    expect(env.AUTH_LOGIN_RATE_LIMIT_WINDOW).toBe('1 hour');
    expect(env.AUTH_REGISTER_RATE_LIMIT_MAX).toBe(250);
    expect(env.AUTH_REGISTER_RATE_LIMIT_WINDOW).toBe('1 hour');
    expect(env.AUTH_REFRESH_RATE_LIMIT_MAX).toBe(250);
    expect(env.AUTH_REFRESH_RATE_LIMIT_WINDOW).toBe('1 hour');
    expect(env.AUTH_FORGOT_PASSWORD_RATE_LIMIT_MAX).toBe(250);
    expect(env.AUTH_FORGOT_PASSWORD_RATE_LIMIT_WINDOW).toBe('1 hour');
    expect(env.AUTH_VERIFY_OTP_RATE_LIMIT_MAX).toBe(250);
    expect(env.AUTH_VERIFY_OTP_RATE_LIMIT_WINDOW).toBe('1 hour');
    expect(env.AUTH_CHANGE_EMAIL_RATE_LIMIT_MAX).toBe(250);
    expect(env.AUTH_CHANGE_EMAIL_RATE_LIMIT_WINDOW).toBe('1 hour');
  });

  it('rejects an invalid auth rate-limit window', () => {
    expect(() =>
      parseEnv({ ...required, AUTH_LOGIN_RATE_LIMIT_WINDOW: 'not-a-window' }),
    ).toThrow('Invalid environment configuration');
  });

  it('rejects an invalid forgot-password/verify-otp rate-limit window', () => {
    expect(() =>
      parseEnv({
        ...required,
        AUTH_FORGOT_PASSWORD_RATE_LIMIT_WINDOW: 'not-a-window',
      }),
    ).toThrow('Invalid environment configuration');
    expect(() =>
      parseEnv({
        ...required,
        AUTH_VERIFY_OTP_RATE_LIMIT_WINDOW: 'not-a-window',
      }),
    ).toThrow('Invalid environment configuration');
    expect(() =>
      parseEnv({
        ...required,
        AUTH_CHANGE_EMAIL_RATE_LIMIT_WINDOW: 'not-a-window',
      }),
    ).toThrow('Invalid environment configuration');
  });

  it('rejects a missing required Supabase value', () => {
    expect(() =>
      parseEnv({
        SUPABASE_URL: required.SUPABASE_URL,
        SUPABASE_JWT_ISSUER: required.SUPABASE_JWT_ISSUER,
        SUPABASE_JWT_AUDIENCE: required.SUPABASE_JWT_AUDIENCE,
      }),
    ).toThrow('Invalid environment configuration');
  });

  it('accepts complete optional Mapbox Search Box configuration', () => {
    const env = parseEnv({
      ...required,
      MAPBOX_ACCESS_TOKEN: 'pk.test-token',
      MAPBOX_SEARCH_PROXIMITY: '-118.114,33.783',
      MAPBOX_SEARCH_BBOX: '-118.13,33.77,-118.09,33.80',
    });

    expect(env).toMatchObject({
      MAPBOX_ACCESS_TOKEN: 'pk.test-token',
      MAPBOX_SEARCH_PROXIMITY: '-118.114,33.783',
      MAPBOX_SEARCH_BBOX: '-118.13,33.77,-118.09,33.80',
    });
  });

  it('rejects partial or malformed Mapbox Search Box configuration', () => {
    expect(() =>
      parseEnv({ ...required, MAPBOX_ACCESS_TOKEN: 'pk.test-token' }),
    ).toThrow('Invalid environment configuration');
    expect(() =>
      parseEnv({
        ...required,
        MAPBOX_ACCESS_TOKEN: 'pk.test-token',
        MAPBOX_SEARCH_PROXIMITY: 'bad',
        MAPBOX_SEARCH_BBOX: '-118.13,33.77,-118.09,33.80',
      }),
    ).toThrow('Invalid environment configuration');
  });

  it.each([
    ['development', undefined, true],
    ['production', undefined, false],
    ['test', undefined, false],
    ['development', 'false', false],
    ['production', 'true', true],
    ['test', 'true', true],
  ])('parses LOG_PRETTY for %s with override %s', (nodeEnv, pretty, expected) => {
    expect(parseEnv({ ...required, NODE_ENV: nodeEnv, LOG_PRETTY: pretty }).LOG_PRETTY).toBe(expected);
  });

  it('rejects invalid LOG_PRETTY', () => {
    expect(() => parseEnv({ ...required, LOG_PRETTY: 'sometimes' })).toThrow('Invalid environment configuration');
  });
});
