import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Environment } from '../../src/config/env.js';
import { createSupabaseResources } from '../../src/plugins/supabase.js';
import { buildTestApp, TEST_ENV } from '../helpers/build-test-app.js';

const url = '/graphql/pet-screen';
const userId = '11111111-1111-4111-8111-111111111111';
const otherUserId = '22222222-2222-4222-8222-222222222222';
const headers = { authorization: 'Bearer token' };
const selection = `{
  dailyLoginEarned nextResetAt wallet { balance equippedOutfit ownedOutfits }
  wardrobe { category itemId }
  catalog { tiers { rarity weight chance duplicateRefund } items { itemId name category rarity imageUrl } }
}`;
const query = `mutation { openPetScreen ${selection} }`;
const upstreamError = { data: null, error: { code: 'XX000', message: 'secret database detail' } };
const wallet = { balance: 15, equippedOutfit: null, ownedOutfits: ['lb_cap'] };
const tierRows = [
  { rarity: 'legendary', weight: 1, duplicate_refund: 20 },
  { rarity: 'common', weight: 16, duplicate_refund: 2 },
];
const itemRows = [
  { item_id: 'lb_cap', name: 'LB Cap', category: 'hats', rarity: 'common', storage_bucket: 'navipet-art', storage_path: 'hats/LB Cap.png' },
];
const catalog = {
  tiers: [
    { rarity: 'common', weight: 16, chance: 1, duplicateRefund: 2 },
    { rarity: 'legendary', weight: 1, chance: 0, duplicateRefund: 20 },
  ],
  items: [{
    itemId: 'lb_cap', name: 'LB Cap', category: 'hats', rarity: 'common',
    imageUrl: `${TEST_ENV.SUPABASE_URL}/storage/v1/object/public/navipet-art/hats/LB%20Cap.png`,
  }],
};
const wardrobe = [{ category: 'hats', itemId: 'lb_cap' }];

let app: FastifyInstance | undefined;
afterEach(async () => {
  await app?.close();
  vi.useRealTimers();
});

async function setup(env: Partial<Environment> = {}) {
  const resources = createSupabaseResources(TEST_ENV);
  const claim = vi.fn().mockResolvedValue({ data: { status: 'ok', balance: 15, earned: 5 }, error: null });
  const getWallet = vi.fn().mockResolvedValue({ data: wallet, error: null });
  const rpc = vi.fn((name: string): unknown => {
    if (name === 'claim_daily_login') return claim();
    if (name === 'get_pet_gems') return getWallet();
    throw new Error(`Unexpected RPC ${name}`);
  });
  const eq = vi.fn().mockResolvedValue({ data: [{ category: 'hats', outfit_id: 'lb_cap' }], error: null });
  const getTiers = vi.fn().mockResolvedValue({ data: tierRows, error: null });
  const getItems = vi.fn().mockResolvedValue({ data: itemRows, error: null });
  const from = vi.fn((table: string) => ({
    select: () => {
      if (table === 'pet_wardrobe') return { eq };
      if (table === 'pet_rarity_tiers') return { overrideTypes: getTiers };
      if (table === 'pet_item_catalog') return { overrideTypes: getItems };
      throw new Error(`Unexpected table ${table}`);
    },
  }));
  const forAccessToken = vi.fn().mockReturnValue({ rpc, from, storage: resources.publicClient.storage });
  const server = await buildTestApp(env, {
    authVerifier: {
      verify: (token) => Promise.resolve({
        id: token === 'other-token' ? otherUserId : userId, sessionPurpose: 'standard',
      }),
    },
    supabaseResources: { ...resources, forAccessToken },
  });
  app = server;
  const post = (payload: object = { query }, auth = headers) =>
    server.inject({ method: 'POST', url, headers: auth, payload });
  return { server, post, forAccessToken, claim, getWallet, from, eq, getTiers, getItems };
}

function date(iso: string) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(iso));
}

describe('pet screen GraphQL', () => {
  it('requires bearer authentication before accessing Supabase', async () => {
    const { server, forAccessToken } = await setup();
    const response = await server.inject({ method: 'POST', url, payload: { query } });
    expect(response.statusCode).toBe(401);
    expect(forAccessToken).not.toHaveBeenCalled();
  });

  it('waits for the claim before starting any reads and returns the full screen', async () => {
    date('2026-12-07T20:00:00Z');
    const { post, claim, getWallet, from, eq, forAccessToken } = await setup({ NODE_ENV: 'production' });
    let finishClaim!: () => void;
    claim.mockImplementationOnce(() => new Promise((resolve) => {
      finishClaim = () => { resolve({ data: { status: 'ok', balance: 15, earned: 5 }, error: null }); };
    }));

    const responsePending = post().then((value) => value);
    await vi.waitFor(() => { expect(claim).toHaveBeenCalledOnce(); });
    const readsBeforeClaim = getWallet.mock.calls.length + from.mock.calls.length;
    finishClaim();
    const response = await responsePending;
    expect(readsBeforeClaim).toBe(0);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: {
        openPetScreen: { dailyLoginEarned: 5, nextResetAt: '2026-12-08T08:00:00.000Z', wallet, wardrobe, catalog },
      },
    });
    expect(forAccessToken).toHaveBeenCalledExactlyOnceWith('token');
    expect(eq).toHaveBeenCalledExactlyOnceWith('user_id', userId);
  });

  it.each([
    ['wallet', 'getWallet'],
    ['wardrobe', 'eq'],
    ['catalog', 'getItems'],
    ['dailyLoginEarned', 'claim'],
  ] as const)('returns other fields when %s fails', async (field, failingCall) => {
    date('2026-12-07T20:00:00Z');
    const fakes = await setup();
    fakes[failingCall].mockResolvedValueOnce(upstreamError);
    const response = await fakes.post();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      data: {
        openPetScreen: {
          dailyLoginEarned: 5, nextResetAt: '2026-12-08T08:00:00.000Z', wallet, wardrobe, catalog,
          [field]: null,
        },
      },
      errors: [{ message: 'Unable to load pet screen data.', path: ['openPetScreen', field] }],
    });
  });

  it('shares a single claim and set of reads across aliases and repeated fields', async () => {
    const { post, claim, getWallet, from, forAccessToken } = await setup();
    const response = await post({
      query: `mutation {
        a: openPetScreen ${selection}
        b: openPetScreen ${selection}
        a: openPetScreen { balanceAlias: wallet { balance } wallet { balance } }
      }`,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ data: { a: { balanceAlias: { balance: 15 } }, b: { wallet } } });
    expect(response.json()).not.toHaveProperty('errors');
    expect(claim).toHaveBeenCalledOnce();
    expect(getWallet).toHaveBeenCalledOnce();
    expect(forAccessToken).toHaveBeenCalledOnce();
    expect(from.mock.calls.map(([table]) => table).sort()).toEqual(['pet_item_catalog', 'pet_rarity_tiers', 'pet_wardrobe']);
  });

  it('shares concurrent misses and cached catalog across users, then refreshes at expiry', async () => {
    date('2026-12-07T20:00:00Z');
    const { post, getTiers, getItems, getWallet, eq } = await setup();
    let finishCatalog!: () => void;
    getItems.mockImplementationOnce(() => new Promise((resolve) => {
      finishCatalog = () => { resolve({ data: itemRows, error: null }); };
    }));

    const first = post().then((value) => value);
    await vi.waitFor(() => { expect(getItems).toHaveBeenCalledOnce(); });
    const second = post({ query }, { authorization: 'Bearer other-token' }).then((value) => value);
    await vi.waitFor(() => { expect(getWallet).toHaveBeenCalledTimes(2); });
    vi.setSystemTime(new Date('2026-12-07T20:00:00Z'));
    finishCatalog();
    for (const response of await Promise.all([first, second])) {
      expect(response.json()).toMatchObject({ data: { openPetScreen: { catalog } } });
    }
    expect(getTiers).toHaveBeenCalledOnce();
    expect(getItems).toHaveBeenCalledOnce();
    expect(eq.mock.calls).toEqual([['user_id', userId], ['user_id', otherUserId]]);

    vi.setSystemTime(new Date('2026-12-07T20:09:59.999Z'));
    expect((await post()).json()).toMatchObject({ data: { openPetScreen: { catalog } } });
    expect(getItems).toHaveBeenCalledOnce();

    vi.setSystemTime(new Date('2026-12-07T20:10:00.000Z'));
    expect((await post()).json()).toMatchObject({ data: { openPetScreen: { catalog } } });
    expect(getItems).toHaveBeenCalledTimes(2);
    expect(getTiers).toHaveBeenCalledTimes(2);
    expect(getWallet).toHaveBeenCalledTimes(4);
    expect(eq).toHaveBeenCalledTimes(4);
  });

  it('retries the catalog after failure and caches the successful retry', async () => {
    const { post, getTiers, getItems } = await setup();
    getItems.mockResolvedValueOnce(upstreamError);
    expect((await post()).json()).toMatchObject({ data: { openPetScreen: { catalog: null } } });
    expect((await post()).json()).toMatchObject({ data: { openPetScreen: { catalog } } });
    expect((await post()).json()).toMatchObject({ data: { openPetScreen: { catalog } } });
    expect(getItems).toHaveBeenCalledTimes(2);
    expect(getTiers).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['2026-03-08T07:59:59Z', '2026-03-08T08:00:00.000Z'],
    ['2026-03-08T08:00:00Z', '2026-03-09T07:00:00.000Z'],
    ['2026-11-01T06:59:59Z', '2026-11-01T07:00:00.000Z'],
    ['2026-11-01T07:00:00Z', '2026-11-02T08:00:00.000Z'],
  ])('reports the next Pacific midnight at %s', async (now, nextResetAt) => {
    date(now);
    const { post } = await setup();
    expect((await post({ query: 'mutation { openPetScreen { nextResetAt } }' })).json())
      .toEqual({ data: { openPetScreen: { nextResetAt } } });
  });

  it.each([
    ['batches', [{ query }, { query }], 422],
    ['oversized query text', { query: query + ' '.repeat(4096) }, 422],
    ['oversized request bodies', { query: query + ' '.repeat(8192) }, 413],
    ['too many tokens', { query: `mutation { openPetScreen { ${'nextResetAt '.repeat(260)} } }` }, 400],
    ['excessive depth', {
      query: `mutation { openPetScreen { ${'... on PetScreen { '.repeat(8)} dailyLoginEarned ${'}'.repeat(8)} } }`,
    }, 400],
    ['production schema introspection', { query: '{ hidden: __schema { queryType { name } } }' }, 400],
    ['production type introspection', { query: '{ hidden: __type(name: "PetScreen") { name } }' }, 400],
    ['unknown operation', { query: `mutation Open { openPetScreen ${selection} }`, operationName: 'Unknown' }, 400],
  ] as const)('rejects %s without claiming', async (_name, payload, status) => {
    const { post, forAccessToken } = await setup({ NODE_ENV: 'production' });
    expect((await post(payload)).statusCode).toBe(status);
    expect(forAccessToken).not.toHaveBeenCalled();
  });

  it('exposes only POST and applies the global rate limit', async () => {
    const { server, post, claim } = await setup({ RATE_LIMIT_MAX: 1 });
    expect((await server.inject({ method: 'GET', url, headers })).statusCode).toBe(404);
    expect((await server.inject({ method: 'GET', url: '/graphiql', headers })).statusCode).toBe(404);
    expect((await post()).statusCode).toBe(200);
    expect((await post()).statusCode).toBe(429);
    expect(claim).toHaveBeenCalledOnce();
  });

  it('documents the POST and bearer requirement in OpenAPI', async () => {
    const { server } = await setup({ DOCS_ENABLED: true });
    const response = await server.inject({ method: 'GET', url: '/docs/json' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      paths: { [url]: { post: { security: [{ bearerAuth: [] }] } } },
    });
  });
});
