import type { SupabaseClient } from '@supabase/supabase-js';
import type { FastifyBaseLogger } from 'fastify';

import { AppError } from '../../common/errors/app-error.js';
import { ErrorCode } from '../../common/errors/error-codes.js';
import { packRarities, type PackRarity } from './pack.schema.js';

type RarityTierRow = { rarity: PackRarity; weight: number; duplicate_refund: number };
type CatalogItemRow = {
  item_id: string;
  name: string;
  category: 'hats' | 'clothes' | 'accessories';
  rarity: PackRarity;
  storage_bucket: string;
  storage_path: string;
};

export function readPetWardrobe(client: SupabaseClient, userId: string) {
  return client.from('pet_wardrobe').select('category,outfit_id').eq('user_id', userId);
}

export async function readPetCatalog(client: SupabaseClient, log: FastifyBaseLogger) {
  const [tiers, items] = await Promise.all([
    client.from('pet_rarity_tiers').select('rarity,weight,duplicate_refund')
      .overrideTypes<RarityTierRow[], { merge: false }>(),
    client.from('pet_item_catalog').select('item_id,name,category,rarity,storage_bucket,storage_path')
      .overrideTypes<CatalogItemRow[], { merge: false }>(),
  ]);

  const tierRows = tiers.data;
  const itemRows = items.data;
  if (tiers.error || items.error || !tierRows || !itemRows) {
    log.error({ codes: [tiers.error?.code, items.error?.code] }, 'Unable to load pet pack catalog');
    throw new AppError({
      code: ErrorCode.INTERNAL_ERROR,
      statusCode: 503,
      message: 'Unable to load pet pack catalog.',
    });
  }

  const populated = new Set(itemRows.map((item) => item.rarity));
  const totalWeight = tierRows.reduce((total, tier) =>
    total + (populated.has(tier.rarity) ? tier.weight : 0), 0);

  return {
    tiers: tierRows.sort((a, b) => packRarities.indexOf(a.rarity) - packRarities.indexOf(b.rarity))
      .map((tier) => ({
        rarity: tier.rarity,
        weight: tier.weight,
        chance: populated.has(tier.rarity) ? tier.weight / totalWeight : 0,
        duplicateRefund: tier.duplicate_refund,
      })),
    items: itemRows.map((item) => ({
      itemId: item.item_id,
      name: item.name,
      category: item.category,
      rarity: item.rarity,
      imageUrl: client.storage.from(item.storage_bucket).getPublicUrl(item.storage_path).data.publicUrl,
    })),
  };
}
