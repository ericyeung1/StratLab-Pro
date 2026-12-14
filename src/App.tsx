import React, { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppShell, NAV_ITEMS, type PageId } from './components/AppShell';
import { AIAssistantDrawer, AIAssistantPanel, type AIWorkspaceContext } from './components/AIAssistantDrawer';
import { AuthGate, type AuthUser } from './components/AuthGate';
import { CommandPalette } from './components/CommandPalette';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HelpDrawer, GuidedTourOverlay } from './components/HelpCenter';
import { apiFetch, setSessionToken, setUnauthorizedHandler } from './lib/api';
import { GUIDED_TOUR_STEPS } from './lib/helpContent';
import {
  buildWorkspaceUrl,
  getConfiguredTerminalWebUrl,
  parseWorkspaceUrl,
} from './lib/researchRouting';
import { DashboardPage } from './pages/DashboardPage';

const ScannerPage = lazy(() => import('./pages/ScannerPage').then((m) => ({ default: m.ScannerPage })));
const SmartMoneyPage = lazy(() => import('./pages/SmartMoneyPage').then((m) => ({ default: m.SmartMoneyPage })));
const MarketDataPage = lazy(() => import('./pages/MarketDataPage').then((m) => ({ default: m.MarketDataPage })));
const StrategyLibraryPage = lazy(() => import('./pages/StrategyLibraryPage').then((m) => ({ default: m.StrategyLibraryPage })));
const BacktestPage = lazy(() => import('./pages/BacktestPage').then((m) => ({ default: m.BacktestPage })));
const PortfolioPage = lazy(() => import('./pages/PortfolioPage').then((m) => ({ default: m.PortfolioPage })));
const OptimizationPage = lazy(() => import('./pages/OptimizationPage').then((m) => ({ default: m.OptimizationPage })));
const ValidationPage = lazy(() => import('./pages/ValidationPage').then((m) => ({ default: m.ValidationPage })));
const RiskSimulatorPage = lazy(() => import('./pages/RiskSimulatorPage').then((m) => ({ default: m.RiskSimulatorPage })));
const TradeJournalPage = lazy(() => import('./pages/TradeJournalPage').then((m) => ({ default: m.TradeJournalPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

function WorkspaceSkeleton() {
  return (
    <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading workspace">
      <div className="h-8 w-56 rounded bg-slate-800/70" />
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[1, 2, 3, 4].map((i) => (
          <div key={i} className="h-24 rounded-xl bg-[#111827] border border-slate-800" />
        ))}
      </div>
      <div className="h-64 rounded-xl bg-[#111827] border border-slate-800" />
    </div>
  );
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 20_000,
      retry: 1,
    },
  },
});

function readInitialRoute() {
  if (typeof window === 'undefined') {
    return parseWorkspaceUrl('/research', '', '');
  }
  return parseWorkspaceUrl(window.location.pathname, window.location.search, window.location.hash);
}

function MainApp({ terminalWebUrl, ecosystemShellUrl }: { terminalWebUrl: string | null; ecosystemShellUrl: string | null }) {
  const initialRoute = useRef(readInitialRoute()).current;

  const [activePage, setActivePage] = useState<PageId>(initialRoute.page);
  const [aiDrawerOpen, setAiDrawerOpen] = useState(false);
  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [helpDrawerOpen, setHelpDrawerOpen] = useState(false);
  const [tourStepIndex, setTourStepIndex] = useState<number | null>(null);

  // Cross-workspace deep-link state persisted in URL routing (Stage S07)
  const [selectedSymbol, setSelectedSymbol] = useState<string>(initialRoute.symbol || 'SOXL');
  const [selectedStrategyId, setSelectedStrategyId] = useState<number | null>(initialRoute.strategyId);
  const [selectedBacktestId, setSelectedBacktestId] = useState<number | null>(initialRoute.backtestId);
  const [selectedSnapshotId, setSelectedSnapshotId] = useState<number | null>(initialRoute.snapshotId);
  const [scannerTab, setScannerTab] = useState<'scanner' | 'blotter' | 'correlation'>(
    initialRoute.scannerTab || 'blotter'
  );
  const isPoppingRef = useRef(false);

  // Sync browser URL on navigation / ID selection while preserving refresh & back/forward semantics
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (isPoppingRef.current) {
      isPoppingRef.current = false;
      return;
    }
    const nextUrl = buildWorkspaceUrl({
      page: activePage,
      strategyId: selectedStrategyId,
      backtestId: selectedBacktestId,
      symbol: selectedSymbol,
      snapshotId: selectedSnapshotId,
      scannerTab,
    });
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (currentUrl !== nextUrl) {
      const replaceInitial = window.location.pathname === '/' || window.location.hash.startsWith('#/');
      if (replaceInitial) {
        window.history.replaceState(null, '', nextUrl);
      } else {
        window.history.pushState(null, '', nextUrl);
      }
    }
  }, [activePage, selectedStrategyId, selectedBacktestId, selectedSymbol, selectedSnapshotId, scannerTab]);

  // Restore workspace context on browser Back / Forward
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onPopState = () => {
      isPoppingRef.current = true;
      const parsed = parseWorkspaceUrl(window.location.pathname, window.location.search, window.location.hash);
      setActivePage(parsed.page);
      if (parsed.symbol) setSelectedSymbol(parsed.symbol);
      setSelectedStrategyId(parsed.strategyId);
      setSelectedBacktestId(parsed.backtestId);
      setSelectedSnapshotId(parsed.snapshotId);
      setScannerTab(parsed.scannerTab);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const goToTourStep = (nextIdx: number) => {
    const clamped = Math.max(0, Math.min(GUIDED_TOUR_STEPS.length - 1, nextIdx));
    const step = GUIDED_TOUR_STEPS[clamped];
    if (step.page === 'scanner') setScannerTab('blotter');
    setActivePage(step.page);
    setTourStepIndex(clamped);
  };

  // Global Ctrl+K / Cmd+K and ? Help shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setCommandPaletteOpen((open) => !open);
        return;
      }
      if (e.key === 'Escape' && helpDrawerOpen) {
        setHelpDrawerOpen(false);
        return;
      }
      const target = e.target as HTMLElement | null;
      const isTyping =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable);
      if (!isTyping && !e.ctrlKey && !e.metaKey && !e.altKey && e.key === '?') {
        e.preventDefault();
        setHelpDrawerOpen((open) => !open);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [helpDrawerOpen]);

  const openSymbolChart = (symbol: string) => {
    setSelectedSymbol(symbol.toUpperCase());
    setActivePage('market-data');
  };

  const openStrategyDetail = (strategyId: number) => {
    setSelectedStrategyId(strategyId);
    setActivePage('strategies');
  };

  const openBacktestRun = (runId: number) => {
    setSelectedBacktestId(runId);
    setActivePage('backtest');
  };

  const openPaperBlotter = () => {
    setScannerTab('blotter');
    setActivePage('scanner');
  };

  const activeNav = NAV_ITEMS.find((n) => n.id === activePage) || NAV_ITEMS[0];
  const aiContext: AIWorkspaceContext = {
    pageLabel: activeNav.label,
    symbol: activePage === 'market-data' ? selectedSymbol : undefined,
    strategyId: activePage === 'strategies' ? selectedStrategyId : undefined,
    backtestId: activePage === 'backtest' ? selectedBacktestId : undefined,
  };

  return (
    <>
      <AppShell
        activePage={activePage}
        onNavigate={(p) => {
          if (p === 'scanner') setScannerTab('blotter');
          setActivePage(p);
        }}
        onOpenAiDrawer={() => setAiDrawerOpen(true)}
        onOpenCommandPalette={() => setCommandPaletteOpen(true)}
        onOpenHelp={() => setHelpDrawerOpen(true)}
        onStartTour={() => goToTourStep(0)}
        ecosystemShellUrl={ecosystemShellUrl}
      >
        <ErrorBoundary
          resetKey={activePage}
          onReturnDashboard={() => setActivePage('dashboard')}
        >
          <Suspense fallback={<WorkspaceSkeleton />}>
            {activePage === 'dashboard' && (
              <DashboardPage
                onNavigate={setActivePage}
                onOpenAiDrawer={() => setAiDrawerOpen(true)}
                onOpenSymbol={openSymbolChart}
                onOpenStrategy={openStrategyDetail}
                onOpenBacktest={openBacktestRun}
                onOpenBlotter={openPaperBlotter}
              />
            )}
            {activePage === 'scanner' && (
              <ScannerPage
                initialTab={scannerTab}
                terminalWebUrl={terminalWebUrl}
                onChangeTab={setScannerTab}
                onOpenSymbolChart={openSymbolChart}
                onNavigateJournal={() => setActivePage('journal')}
              />
            )}
            {activePage === 'smart-money' && (
              <SmartMoneyPage
                initialSnapshotId={selectedSnapshotId}
                terminalWebUrl={terminalWebUrl}
                onSelectSnapshot={setSelectedSnapshotId}
                onOpenSymbolChart={openSymbolChart}
                onOpenBlotter={openPaperBlotter}
              />
            )}
            {activePage === 'market-data' && (
              <MarketDataPage
                initialSymbol={selectedSymbol}
                terminalWebUrl={terminalWebUrl}
                onSelectSymbol={setSelectedSymbol}
              />
            )}
            {activePage === 'strategies' && (
              <StrategyLibraryPage
                initialStrategyId={selectedStrategyId}
                onSelectStrategy={setSelectedStrategyId}
                onNavigate={setActivePage}
                onOpenAiDrawer={() => setAiDrawerOpen(true)}
              />
            )}
            {activePage === 'backtest' && (
              <BacktestPage
                initialRunId={selectedBacktestId}
                terminalWebUrl={terminalWebUrl}
                onSelectRun={setSelectedBacktestId}
              />
            )}
            {activePage === 'portfolio' && <PortfolioPage />}
            {activePage === 'optimization' && <OptimizationPage />}
            {activePage === 'validation' && <ValidationPage />}
            {activePage === 'risk' && <RiskSimulatorPage onOpenBlotter={openPaperBlotter} />}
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
                <AIAssistantPanel embedded activeContext={aiContext} />
              </div>
            )}
            {activePage === 'settings' && <SettingsPage />}
          </Suspense>
        </ErrorBoundary>
      </AppShell>

      <AIAssistantDrawer
        open={aiDrawerOpen}
        onClose={() => setAiDrawerOpen(false)}
        activeContext={aiContext}
      />

      <CommandPalette
        open={commandPaletteOpen}
        onClose={() => setCommandPaletteOpen(false)}
        onNavigate={setActivePage}
        onSelectSymbol={openSymbolChart}
        onSelectStrategy={openStrategyDetail}
        onOpenHelp={() => setHelpDrawerOpen(true)}
        onStartTour={() => goToTourStep(0)}
      />

      <HelpDrawer
        open={helpDrawerOpen}
        activePage={activePage}
        onClose={() => setHelpDrawerOpen(false)}
        onNavigate={(p) => {
          if (p === 'scanner') setScannerTab('blotter');
          setActivePage(p);
        }}
        onStartTour={(startIdx = 0) => goToTourStep(startIdx)}
      />

      <GuidedTourOverlay
        stepIndex={tourStepIndex}
        onChangeStep={goToTourStep}
        onExit={() => setTourStepIndex(null)}
        onOpenFullGuide={() => setHelpDrawerOpen(true)}
      />
    </>
  );
}

export default function App() {
  const [authReady, setAuthReady] = useState(false);
  const [authUser, setAuthUser] = useState<AuthUser | null>(null);
  const [terminalWebUrl, setTerminalWebUrl] = useState<string | null>(() => getConfiguredTerminalWebUrl());
  const [ecosystemShellUrl, setEcosystemShellUrl] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<{
    hasUsers: boolean;
    singleUserMode: boolean;
    localNoAuth: boolean;
  }>({ hasUsers: false, singleUserMode: true, localNoAuth: false });

  useEffect(() => {
    let active = true;
    const checkAuth = async () => {
      try {
        const [st, caps] = await Promise.all([
          apiFetch<{
            hasUsers: boolean;
            singleUserMode: boolean;
            localNoAuth?: boolean;
          }>('/api/auth/status'),
          apiFetch<{ terminalWebUrl?: string | null; ecosystemShellUrl?: string | null }>('/api/capabilities').catch(() => null),
        ]);
        if (!active) return;
        if (caps?.terminalWebUrl) {
          setTerminalWebUrl(getConfiguredTerminalWebUrl(caps.terminalWebUrl));
        }
        if (caps?.ecosystemShellUrl) {
          const cleanShell = caps.ecosystemShellUrl.replace(/\/+$/, '');
          setEcosystemShellUrl(cleanShell);
          if (!document.querySelector('script[data-eco-switcher]')) {
            const s = document.createElement('script');
            s.type = 'module';
            s.src = `${cleanShell}/eco/app-switcher.js`;
            s.setAttribute('data-eco-switcher', '1');
            document.head.appendChild(s);
          }
        }
        setAuthStatus({
          hasUsers: Boolean(st.hasUsers),
          singleUserMode: Boolean(st.singleUserMode),
          localNoAuth: Boolean(st.localNoAuth),
        });
        if (st.localNoAuth) {
          setAuthUser({ id: 1, username: 'local', role: 'admin' });
          setAuthReady(true);
          return;
        }
        try {
          const me = await apiFetch<{ user: AuthUser }>('/api/auth/me');
          if (!active) return;
          setAuthUser(me.user);
        } catch {
          if (!active) return;
          setAuthUser(null);
        }
      } catch {
        // Ignore startup network hiccup; AuthGate will retry on submit
      } finally {
        if (active) setAuthReady(true);
      }
    };

    setUnauthorizedHandler(() => {
      setSessionToken(null);
      setAuthUser(null);
    });

    void checkAuth();
    return () => {
      active = false;
    };
  }, []);

  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex items-center justify-center p-6">
        <WorkspaceSkeleton />
      </div>
    );
  }

  if (!authUser) {
    return (
      <AuthGate
        hasUsers={authStatus.hasUsers}
        singleUserMode={authStatus.singleUserMode}
        onAuthenticated={(u) => {
          setAuthUser(u);
          queryClient.clear();
        }}
      />
    );
  }

  return (
    <QueryClientProvider client={queryClient}>
      <MainApp terminalWebUrl={terminalWebUrl} ecosystemShellUrl={ecosystemShellUrl} />
    </QueryClientProvider>
  );
}
