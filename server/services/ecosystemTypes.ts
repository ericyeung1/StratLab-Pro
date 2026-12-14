export interface CanonicalBar {
  schemaVersion: 1;
  instrumentId: string;
  interval: string;
  openTime: string;
  closeTime: string;
  timeMeaning: 'bar-open';
  calendar: string;
  exchangeTimezone: string;
  sessionScope: 'rth' | 'extended' | '24x7';
  adjustments: 'none' | 'split' | 'split+dividend';
  status: 'final' | 'partial';
  provider: string;
  retrievedAt: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}
