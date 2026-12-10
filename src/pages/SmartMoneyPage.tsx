import React from 'react';
import { apiFetch } from '../lib/api';
import { SmartMoneyWidget } from '../modules/smart-money/ui/SmartMoneyWidget';

interface SmartMoneyPageProps {
  onOpenSymbolChart: (symbol: string) => void;
  onOpenBlotter?: () => void;
}

export function SmartMoneyPage({ onOpenSymbolChart, onOpenBlotter }: SmartMoneyPageProps) {
  return (
    <SmartMoneyWidget
      apiBase="/api/smart-money"
      fetcher={apiFetch}
      onOpenSymbolChart={onOpenSymbolChart}
      onOpenBlotter={onOpenBlotter}
    />
  );
}
