import { apiClient } from '../../lib/api';

export type BillingModel = 'PER_DUTY' | 'PER_BOOKING';

export interface PartyOption {
  id: string;
  name: string;
  zolexora_id?: string | null;
  client_code?: string | null;
  vendor_code?: string | null;
  is_client?: boolean;
  is_vendor?: boolean;
  is_self?: boolean;
}

export interface RateCardRule {
  rule_type: string;
  name: string;
  base_amount: number;
  quantity_included: number;
  rate_per_unit: number;
  is_percentage: boolean;
  percentage_value: number;
  sequence: number;
}

export interface RateCard {
  id: string;
  name: string;
  side: 'CUSTOMER' | 'VENDOR';
  service_type: string;
  billing_model?: BillingModel;
  party_id?: string;
  customer_id?: string;
  vendor_id?: string;
  active: boolean;
}

export const fetchParties = async (): Promise<PartyOption[]> => {
  return apiClient<PartyOption[]>('/api/v1/crm/parties?limit=500');
};

export const createRateCard = async (payload: any): Promise<RateCard> => {
  return apiClient<RateCard>('/api/v1/rate-cards', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const createSubRateCard = async ({
  rateCardId,
  payload,
}: {
  rateCardId: string;
  payload: { party_id: string; billing_model?: BillingModel; rules: any[]; effective_from?: string };
}): Promise<RateCard> => {
  return apiClient<RateCard>(`/api/v1/rate-cards/${encodeURIComponent(rateCardId)}/sub-rate-cards`, {
    method: 'POST',
    body: JSON.stringify(payload),
  });
};

export const createVendorRateCard = createSubRateCard;
