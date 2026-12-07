import React, { useState } from 'react';
import {
  LayoutDashboard,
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
} from 'lucide-react';

export type PageId =
  | 'dashboard'
  | 'market-data'
  | 'strategies'
  | 'backtest'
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
  { id: 'market-data', label: 'Market Data', shortLabel: 'Data', icon: CandlestickChart },
  { id: 'strategies', label: 'Strategy Library', shortLabel: 'Strategies', icon: FileCode2 },
  { id: 'backtest', label: 'Backtest', shortLabel: 'Backtest', icon: Play },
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
  children: React.ReactNode;
}

export function AppShell({
  activePage,
  onNavigate,
  onOpenAiDrawer,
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

        {!sidebarCollapsed && (
          <div className="p-3 border-t border-slate-800/90">
            <div className="px-2 py-1.5">
              <p className="text-xs font-medium text-slate-200 truncate">Local Workspace</p>
              <p className="text-[11px] text-slate-500">Paper Research Mode</p>
            </div>
          </div>
        )}
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col min-h-screen">
        {/* Clean 3-zone Top Header */}
        <header className="sticky top-0 z-30 h-14 bg-[#0B0F17]/95 backdrop-blur border-b border-slate-800/90 px-4 lg:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden w-10 h-10 -ml-1 inline-flex items-center justify-center rounded-lg text-slate-300 hover:bg-slate-800 cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="hidden sm:inline text-slate-500 whitespace-nowrap">ApexSwing Lab</span>
              <span className="hidden sm:inline text-slate-600" aria-hidden="true">/</span>
              <span className="font-semibold text-slate-100 truncate">{currentNav.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <span className="hidden md:inline text-xs text-slate-400 whitespace-nowrap">
              Live Trading Disabled
            </span>
            <button
              type="button"
              onClick={onOpenAiDrawer}
              className="h-9 px-3.5 inline-flex items-center gap-2 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <MessageSquare className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Ask AI</span>
            </button>
          </div>
        </header>

        {/* Page Viewport */}
        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 lg:px-6 py-6 pb-24 lg:pb-8">
          {children}
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (<= 15% viewport cap, 44px+ touch targets) */}
      <nav
        aria-label="Mobile Quick Navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-30 h-15 bg-[#0E1422]/95 backdrop-blur border-t border-slate-800 grid grid-cols-5"
      >
        {(['dashboard', 'market-data', 'strategies', 'backtest', 'journal'] as PageId[]).map((pid) => {
          const item = NAV_ITEMS.find((n) => n.id === pid)!;
          const Icon = item.icon;
          const active = activePage === pid;
          return (
            <button
              key={pid}
              type="button"
              onClick={() => handleSelect(pid)}
              aria-current={active ? 'page' : undefined}
              className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium cursor-pointer ${
                active ? 'text-blue-400' : 'text-slate-400'
              }`}
            >
              <Icon className="w-4 h-4" aria-hidden="true" />
              <span className="truncate">{item.shortLabel}</span>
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
          <div className="relative w-72 max-w-[85vw] bg-[#0E1422] border-r border-slate-800 flex flex-col h-full">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-800">
              <span className="text-base font-semibold text-slate-50">ApexSwing Lab</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="w-10 h-10 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer"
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
                    className={`w-full h-11 px-3.5 flex items-center gap-3 rounded-lg text-sm font-medium cursor-pointer ${
                      active ? 'bg-blue-600/15 text-blue-300' : 'text-slate-300 hover:bg-slate-800/70'
                    }`}
                  >
                    <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                    <span>{item.label}</span>
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-800 text-xs">
              <p className="font-medium text-slate-200">Local Workspace</p>
              <p className="text-slate-500">Paper Research Mode</p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
