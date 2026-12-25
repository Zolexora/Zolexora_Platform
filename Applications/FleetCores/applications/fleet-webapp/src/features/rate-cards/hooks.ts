import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createRateCard, createSubRateCard } from './api';

export const useCreateRateCard = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createRateCard,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rate-cards'] });
    },
  });
};

export const useCreateSubRateCard = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createSubRateCard,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rate-cards'] });
    },
  });
};

export const useCreateVendorRateCard = useCreateSubRateCard;
