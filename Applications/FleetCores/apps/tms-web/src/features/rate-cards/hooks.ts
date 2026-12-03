import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createRateCard, createVendorRateCard } from './api';

export const useCreateRateCard = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createRateCard,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rate-cards'] });
    },
  });
};

export const useCreateVendorRateCard = () => {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: createVendorRateCard,
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['rate-cards'] });
    },
  });
};
