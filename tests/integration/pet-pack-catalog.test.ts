import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSupabaseResources } from '../../src/plugins/supabase.js';
import { buildTestApp, TEST_ENV } from '../helpers/build-test-app.js';

const url = '/pet/packs/catalog';
const headers = { authorization: 'Bearer token' };
const tierRows = [
  { rarity: 'legendary', weight: 1, duplicate_refund: 20 },
  { rarity: 'epic', weight: 2, duplicate_refund: 10 },
  { rarity: 'common', weight: 16, duplicate_refund: 2 },
  { rarity: 'rare', weight: 4, duplicate_refund: 6 },
  { rarity: 'uncommon', weight: 8, duplicate_refund: 4 },
];
const itemRows = [
  { item_id: 'lb_cap', name: 'LB Cap', category: 'hats', rarity: 'common', storage_bucket: 'navipet-art', storage_path: 'hats/LB Cap.png' },
  { item_id: 'ruby_crown', name: 'Ruby Crown', category: 'hats', rarity: 'legendary', storage_bucket: 'alternate-art', storage_path: 'crown.png' },
];

let app: FastifyInstance | undefined;
afterEach(async () => { await app?.close(); });

async function setup(failingTable?: string) {
  const resources = createSupabaseResources(TEST_ENV);
  const from = vi.fn((table: string) => ({
    select: vi.fn().mockReturnValue({
      overrideTypes: vi.fn().mockResolvedValue(table === failingTable
        ? { data: null, error: { code: 'XX000', message: 'secret database detail' } }
        : { data: table === 'pet_rarity_tiers' ? tierRows : itemRows, error: null }),
    }),
  }));
  const forAccessToken = vi.fn().mockReturnValue({ from, storage: resources.publicClient.storage });
  app = await buildTestApp({}, {
    authVerifier: { verify: () => Promise.resolve({ id: '11111111-1111-4111-8111-111111111111', sessionPurpose: 'standard' as const }) },
    supabaseResources: { ...resources, forAccessToken },
  });
  return { app, from, forAccessToken };
}

describe('pet pack catalog', () => {
  it('requires authentication before querying the catalog', async () => {
    const { app, forAccessToken } = await setup();
    expect((await app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect(forAccessToken).not.toHaveBeenCalled();
  });

  it('returns ordered tiers, odds for populated tiers, and public artwork URLs', async () => {
    const { app, from, forAccessToken } = await setup();
    const response = await app.inject({ method: 'GET', url, headers });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({
      tiers: [
        { rarity: 'common', weight: 16, chance: 16 / 17, duplicateRefund: 2 },
        { rarity: 'uncommon', weight: 8, chance: 0, duplicateRefund: 4 },
        { rarity: 'rare', weight: 4, chance: 0, duplicateRefund: 6 },
        { rarity: 'epic', weight: 2, chance: 0, duplicateRefund: 10 },
        { rarity: 'legendary', weight: 1, chance: 1 / 17, duplicateRefund: 20 },
      ],
      items: [
        { itemId: 'lb_cap', name: 'LB Cap', category: 'hats', rarity: 'common', imageUrl: `${TEST_ENV.SUPABASE_URL}/storage/v1/object/public/navipet-art/hats/LB%20Cap.png` },
        { itemId: 'ruby_crown', name: 'Ruby Crown', category: 'hats', rarity: 'legendary', imageUrl: `${TEST_ENV.SUPABASE_URL}/storage/v1/object/public/alternate-art/crown.png` },
      ],
    });
    expect(forAccessToken).toHaveBeenCalledWith('token');
    expect(from).toHaveBeenCalledWith('pet_rarity_tiers');
    expect(from).toHaveBeenCalledWith('pet_item_catalog');
  });

  it.each(['pet_item_catalog', 'pet_rarity_tiers'])('returns a safe 503 when reading %s fails', async (table) => {
    const { app } = await setup(table);
    const response = await app.inject({ method: 'GET', url, headers });
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toContain('secret database detail');
  });
});
