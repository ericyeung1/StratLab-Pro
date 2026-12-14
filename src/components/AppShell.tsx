import React, { useState } from 'react';
import {
  LayoutDashboard,
  Radar,
  CandlestickChart,
  FileCode2,
  Play,
  Grid3x3,
  ShieldCheck,
  Calculator,
  BookOpen,
  MessageSquare,
  Settings,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
  X,
  Search,
  Layers,
  HelpCircle,
  Compass,
  Waves,
} from 'lucide-react';

export type PageId =
  | 'dashboard'
  | 'scanner'
  | 'smart-money'
  | 'market-data'
  | 'strategies'
  | 'backtest'
  | 'portfolio'
  | 'optimization'
  | 'validation'
  | 'risk'
  | 'journal'
  | 'ai'
  | 'settings';

export const NAV_ITEMS: Array<{
  id: PageId;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Dashboard', shortLabel: 'Home', icon: LayoutDashboard },
  { id: 'scanner', label: 'Blotter & Screen', shortLabel: 'Blotter', icon: Radar },
  { id: 'smart-money', label: 'Smart Money Lab', shortLabel: 'Smart', icon: Waves },
  { id: 'market-data', label: 'Datasets & Coverage', shortLabel: 'Data', icon: CandlestickChart },
  { id: 'strategies', label: 'Strategy Library', shortLabel: 'Strategies', icon: FileCode2 },
  { id: 'backtest', label: 'Backtest', shortLabel: 'Backtest', icon: Play },
  { id: 'portfolio', label: 'Portfolio Lab', shortLabel: 'Portfolio', icon: Layers },
  { id: 'optimization', label: 'Optimization', shortLabel: 'Optimize', icon: Grid3x3 },
  { id: 'validation', label: 'Validation', shortLabel: 'Validate', icon: ShieldCheck },
  { id: 'risk', label: 'Risk Simulator', shortLabel: 'Risk', icon: Calculator },
  { id: 'journal', label: 'Trade Journal', shortLabel: 'Journal', icon: BookOpen },
  { id: 'ai', label: 'AI Assistant', shortLabel: 'AI Lab', icon: MessageSquare },
  { id: 'settings', label: 'Settings', shortLabel: 'Settings', icon: Settings },
];

interface AppShellProps {
  activePage: PageId;
  onNavigate: (page: PageId) => void;
  onOpenAiDrawer: () => void;
  onOpenCommandPalette?: () => void;
  onOpenHelp?: () => void;
  onStartTour?: () => void;
  ecosystemShellUrl?: string | null;
  children: React.ReactNode;
}

export function AppShell({
  activePage,
  onNavigate,
  onOpenAiDrawer,
  onOpenCommandPalette,
  onOpenHelp,
  onStartTour,
  ecosystemShellUrl,
  children,
}: AppShellProps) {
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const currentNav = NAV_ITEMS.find((n) => n.id === activePage) || NAV_ITEMS[0];

  const handleSelect = (page: PageId) => {
    onNavigate(page);
    setMobileMenuOpen(false);
  };

  return (
    <div className="min-h-screen bg-[#0B0F17] text-slate-100 flex flex-col lg:flex-row">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-50 focus:px-3.5 focus:py-2 focus:rounded-lg focus:bg-blue-600 focus:text-white focus:text-xs focus:font-medium"
      >
        Skip to main content
      </a>
      {/* Desktop collapsible sidebar */}
      <aside
        aria-label="Primary Navigation"
        className={`hidden lg:flex flex-col shrink-0 bg-[#0E1422] border-r border-slate-800/90 transition-[width] duration-200 ${
          sidebarCollapsed ? 'w-[72px]' : 'w-[248px]'
        }`}
      >
        <div className="h-15 px-4 flex items-center justify-between border-b border-slate-800/90">
          {!sidebarCollapsed && (
            <button
              type="button"
              onClick={() => handleSelect('dashboard')}
              className="text-base font-semibold tracking-tight text-slate-50 whitespace-nowrap shrink-0 cursor-pointer"
            >
              ApexSwing Lab
            </button>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            className="w-9 h-9 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 transition-colors cursor-pointer"
          >
            {sidebarCollapsed ? <PanelLeftOpen className="w-4 h-4" /> : <PanelLeftClose className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 py-4 px-2.5 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activePage === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleSelect(item.id)}
                title={sidebarCollapsed ? item.label : undefined}
                aria-current={active ? 'page' : undefined}
                className={`w-full h-10 px-3 flex items-center gap-3 rounded-lg text-sm font-medium transition-colors cursor-pointer whitespace-nowrap ${
                  active
                    ? 'bg-blue-600/15 text-blue-300'
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/60'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
              </button>
            );
          })}
        </nav>

        <div className="p-2.5 border-t border-slate-800/90 space-y-1">
          {onOpenHelp && (
            <button
              type="button"
              onClick={onOpenHelp}
              title={sidebarCollapsed ? 'Help & Page Guide (?)' : undefined}
              className="w-full h-9 px-3 flex items-center gap-3 rounded-lg text-xs font-medium text-slate-300 hover:text-slate-100 hover:bg-slate-800/60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <HelpCircle className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
              {!sidebarCollapsed && <span className="truncate">Page Guide & Help</span>}
            </button>
          )}
          {onStartTour && !sidebarCollapsed && (
            <button
              type="button"
              onClick={onStartTour}
              className="w-full h-9 px-3 flex items-center gap-3 rounded-lg text-xs font-medium text-slate-400 hover:text-slate-100 hover:bg-slate-800/60 transition-colors cursor-pointer whitespace-nowrap"
            >
              <Compass className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
              <span className="truncate">Interactive Walkthrough</span>
            </button>
          )}
          {!sidebarCollapsed && (
            <div className="px-3 pt-2 pb-1">
              <p className="text-xs font-medium text-slate-200 truncate">Local Workspace</p>
              <p className="text-[11px] text-slate-500">Paper Research Mode</p>
            </div>
          )}
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Clean 3-zone Top Header */}
        <header className="sticky top-0 z-30 h-13 sm:h-14 bg-[#0B0F17]/95 backdrop-blur border-b border-slate-800/90 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden min-w-[44px] min-h-[44px] -ml-1.5 inline-flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-slate-500 whitespace-nowrap">ApexSwing Lab</span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-100 truncate">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {ecosystemShellUrl && React.createElement('eco-app-switcher', { current: 'stratlab' })}
            {onOpenCommandPalette && (
              <button
                type="button"
                onClick={onOpenCommandPalette}
                aria-label="Open command palette (Ctrl+K)"
                className="min-w-[42px] sm:min-w-0 h-10 sm:h-9 px-2.5 sm:px-3 inline-flex items-center justify-center gap-2 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700/90 text-slate-300 text-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Search className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-slate-400" aria-hidden="true" />
                <span className="hidden sm:inline">Quick Jump</span>
                <kbd className="hidden md:inline px-1.5 py-0.5 rounded bg-[#0B0F17] border border-slate-700 font-mono text-[10px] text-slate-400">
                  Ctrl K
                </kbd>
              </button>
            )}
            {onOpenHelp && (
              <button
                type="button"
                onClick={onOpenHelp}
                aria-label="Open Help and Page Guide (?)"
                className="min-w-[42px] sm:min-w-0 h-10 sm:h-9 px-2.5 sm:px-3 inline-flex items-center justify-center gap-1.5 rounded-lg bg-[#111827] hover:bg-slate-800 border border-slate-700/90 text-slate-200 text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <HelpCircle className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-blue-400" aria-hidden="true" />
                <span className="hidden sm:inline">Help</span>
              </button>
            )}
            <span className="hidden xl:inline text-xs text-slate-400 whitespace-nowrap">
              Live Trading Disabled
            </span>
            <button
              type="button"
              onClick={onOpenAiDrawer}
              aria-label="Open AI Assistant"
              className="h-10 sm:h-9 px-3 sm:px-3.5 inline-flex items-center gap-1.5 sm:gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MessageSquare className="w-4 h-4 sm:w-3.5 sm:h-3.5" aria-hidden="true" />
              <span className="sm:hidden">AI</span>
              <span className="hidden sm:inline">Ask AI</span>
            </button>
          </div>
        </header>

        {/* Page Viewport */}
        <main
          id="main-content"
          tabIndex={-1}
          className="flex-1 w-full max-w-[1440px] mx-auto px-3.5 sm:px-4 lg:px-6 py-4 sm:py-6 pb-[calc(5rem+env(safe-area-inset-bottom))] lg:pb-8 focus:outline-none"
        >
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (compact height budget, 44px+ touch targets, safe-area aware) */}
      <nav
        aria-label="Mobile Quick Navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 pb-[env(safe-area-inset-bottom)] bg-[#0E1422]/95 backdrop-blur border-t border-slate-800 grid grid-cols-5"
      >
        {(['dashboard', 'scanner', 'smart-money', 'market-data', 'backtest'] as PageId[]).map((pid) => {
          const item = NAV_ITEMS.find((n) => n.id === pid)!;
          const Icon = item.icon;
          const active = activePage === pid;
          return (
            <button
              key={pid}
              type="button"
              onClick={() => handleSelect(pid)}
              aria-label={item.label}
              aria-current={active ? 'page' : undefined}
              className={`min-h-[50px] py-1.5 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer transition-colors ${
                active ? 'text-blue-400' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span className="truncate leading-tight">{item.shortLabel}</span>
            </button>
          );
        })}
      </nav>

      {/* Mobile Full Slide-Over Navigation Drawer */}
      {mobileMenuOpen && (
        <div className="lg:hidden fixed inset-0 z-50 flex">
          <div
            className="fixed inset-0 bg-black/65"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <div className="relative w-72 max-w-[85vw] bg-[#0E1422] border-r border-slate-800 flex flex-col h-full pb-[env(safe-area-inset-bottom)]">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="text-base font-semibold text-slate-50">ApexSwing Lab</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="min-w-[44px] min-h-[44px] -mr-1.5 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activePage === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleSelect(item.id)}
                    className={`w-full min-h-[44px] px-3.5 flex items-center gap-3 rounded-lg text-sm font-medium cursor-pointer ${
                      active ? 'bg-blue-600/15 text-blue-300' : 'text-slate-300 hover:bg-slate-800/70'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-slate-800 space-y-1 text-xs">
              {onOpenHelp && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenHelp();
                  }}
                  className="w-full min-h-[44px] px-3 flex items-center gap-3 rounded-lg text-slate-200 hover:bg-slate-800/70 cursor-pointer"
                >
                  <HelpCircle className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
                  <span>Page Guide & Help</span>
                </button>
              )}
              {onStartTour && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onStartTour();
                  }}
                  className="w-full min-h-[44px] px-3 flex items-center gap-3 rounded-lg text-slate-300 hover:bg-slate-800/70 cursor-pointer"
                >
                  <Compass className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
                  <span>Interactive Walkthrough</span>
                </button>
              )}
              <div className="px-3 pt-2">
                <p className="font-medium text-slate-200">Local Workspace</p>
                <p className="text-slate-500">Paper Research Mode</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
