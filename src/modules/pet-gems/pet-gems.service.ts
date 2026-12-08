import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyBaseLogger } from 'fastify';

import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';

type PetWallet = { balance: number; equippedOutfit: string | null; ownedOutfits: string[] };

export async function petGemsRpc<T>(client: SupabaseClient, log: FastifyBaseLogger, name: string, args?: Record<string, unknown>): Promise<T> {
  const { data, error } = await client.rpc(name, args) as {
    data: unknown; error: { code?: unknown } | null;
  };
  if (error) {
    const upstreamCode = typeof error.code === 'string' && /^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(error.code)
      ? error.code : undefined;
    log.error({ rpcName: name, upstreamCode }, 'Pet gems RPC failed');
    throw new AppError({
      code: ErrorCode.UPSTREAM_ERROR, statusCode: 502, message: 'Pet gems storage unavailable',
    });
  }
  return data as T;
}

export function readPetWallet(client: SupabaseClient, log: FastifyBaseLogger) {
  return petGemsRpc<PetWallet>(client, log, 'get_pet_gems');
}

export async function claimDailyLogin(client: SupabaseClient, log: FastifyBaseLogger) {
  const result = await petGemsRpc<{ status: string; balance: number; earned: number }>(
    client, log, 'claim_daily_login',
  );
  if (result.status !== 'ok') throw new AppError({
    code: ErrorCode.UPSTREAM_ERROR, statusCode: 502, message: 'Pet gems storage unavailable',
  });
  return { balance: result.balance, earned: result.earned };
}
