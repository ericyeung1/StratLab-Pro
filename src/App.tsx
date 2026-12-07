import React, { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell, type PageId } from './components/AppShell';
import { AIAssistantDrawer, AIAssistantPanel } from './components/AIAssistantDrawer';
import { DashboardPage } from './pages/DashboardPage';
import { MarketDataPage } from './pages/MarketDataPage';
import { StrategyLibraryPage } from './pages/StrategyLibraryPage';
import { BacktestPage } from './pages/BacktestPage';
import { OptimizationPage } from './pages/OptimizationPage';
import { ValidationPage } from './pages/ValidationPage';
import { RiskSimulatorPage } from './pages/RiskSimulatorPage';
import { TradeJournalPage } from './pages/TradeJournalPage';
import { SettingsPage } from './pages/SettingsPage';

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      retry: 1,
    },
  },
});

function MainApp() {
  const [activePage, setActivePage] = useState<PageId>('dashboard');
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);

  return (
    <>
      <AppShell
        activePage={activePage}
        onNavigate={setActivePage}
        onOpenAiDrawer={() => setAiDrawerOpen(true)}
      >
        {activePage === 'dashboard' && (
          <DashboardPage
            onNavigate={setActivePage}
            onOpenAiDrawer={() => setAiDrawerOpen(true)}
          />
        )}
        {activePage === 'market-data' && <MarketDataPage />}
        {activePage === 'strategies' && (
          <StrategyLibraryPage
            onNavigate={setActivePage}
            onOpenAiDrawer={() => setAiDrawerOpen(true)}
          />
        )}
        {activePage === 'backtest' && <BacktestPage />}
        {activePage === 'optimization' && <OptimizationPage />}
        {activePage === 'validation' && <ValidationPage />}
        {activePage === 'risk' && <RiskSimulatorPage />}
        {activePage === 'journal' && <TradeJournalPage />}
        {activePage === 'ai' && (
          <div className="space-y-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-semibold tracking-tight text-slate-50">
                AI Strategy Assistant
              </h1>
              <p className="mt-1 text-sm text-slate-400">
                Turn plain-English swing ideas into schema-valid YAML drafts, analyze backtests, and plan walk-forward experiments.
              </p>
            </div>
            <AIAssistantPanel embedded />
          </div>
        )}
        {activePage === 'settings' && <SettingsPage />}
      </AppShell>

      <AIAssistantDrawer
        open={aiDrawerOpen}
        onClose={() => setAiDrawerOpen(false)}
      />
    </>
  );
}

export default function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <MainApp />
    </QueryClientProvider>
  );
}
