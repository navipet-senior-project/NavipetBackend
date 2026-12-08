import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyBaseLogger } from 'fastify';

import { claimDailyLogin, readPetWallet } from '../pet-gems/pet-gems.service.js';
import { readPetCatalog, readPetWardrobe } from '../pet/pet.reads.js';

const pacific = { timeZone: 'America/Los_Angeles' };
const pacificDate = new Intl.DateTimeFormat('en-US', {
  ...pacific, year: 'numeric', month: 'numeric', day: 'numeric',
});
const pacificHour = new Intl.DateTimeFormat('en-US', {
  ...pacific, hour: 'numeric', hourCycle: 'h23',
});

function nextResetAt(now: number) {
  const parts = pacificDate.formatToParts(now);
  const part = (type: 'year' | 'month' | 'day') => Number(parts.find((value) => value.type === type)?.value);
  // At 08:00 UTC, Pacific time is midnight or 01:00, before the DST transition.
  const candidate = Date.UTC(part('year'), part('month') - 1, part('day') + 1, 8);
  return new Date(candidate - Number(pacificHour.format(candidate)) * 3_600_000).toISOString();
}

export function createPetScreenLoader() {
  const ttl = 10 * 60 * 1000;
  let cached: { value: Awaited<ReturnType<typeof readPetCatalog>>; expiresAt: number } | undefined;
  let pending: ReturnType<typeof readPetCatalog> | undefined;

  function catalogFor(client: SupabaseClient, log: FastifyBaseLogger) {
    if (cached && Date.now() < cached.expiresAt) return Promise.resolve(cached.value);
    // Both tables allow every authenticated user to read all rows.
    pending ??= readPetCatalog(client, log).then((value) => {
      cached = { value, expiresAt: Date.now() + ttl };
      return value;
    }).finally(() => {
      pending = undefined;
    });
    return pending;
  }

  async function part<T>(name: string, log: FastifyBaseLogger, load: () => Promise<T>) {
    try {
      return await load();
    } catch (error) {
      const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
      const upstreamCode = typeof code === 'string' && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(code)
        ? code : undefined;
      log.error({ part: name, upstreamCode }, 'Unable to load pet screen field');
      // GraphQL completion turns this Error into a nullable field error when selected.
      return new Error('Unable to load pet screen data.');
    }
  }

  return async (client: SupabaseClient, userId: string, log: FastifyBaseLogger) => {
    // Taken before the claim: a claim that straddles midnight must not skip a reward day.
    const reset = nextResetAt(Date.now());
    const dailyLoginEarned = await part('dailyLoginEarned', log, async () =>
      (await claimDailyLogin(client, log)).earned);
    const [wallet, wardrobe, catalog] = await Promise.all([
      part('wallet', log, () => readPetWallet(client, log)),
      part('wardrobe', log, async () => {
        const { data, error } = await readPetWardrobe(client, userId);
        if (error) throw error;
        return data.map(({ category, outfit_id }: { category: string; outfit_id: string }) => ({
          category, itemId: outfit_id,
        }));
      }),
      part('catalog', log, () => catalogFor(client, log)),
    ]);
    return { dailyLoginEarned, nextResetAt: reset, wallet, wardrobe, catalog };
  };
}
