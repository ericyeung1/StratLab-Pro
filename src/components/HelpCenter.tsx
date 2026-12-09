import React, { useMemo, useState } from 'react';
import {
  X,
  Compass,
  BookOpen,
  Search,
  ArrowRight,
  ChevronLeft,
  ChevronRight,
  HelpCircle,
} from 'lucide-react';
import { NAV_ITEMS, type PageId } from './AppShell';
import {
  GLOSSARY_TERMS,
  GUIDED_TOUR_STEPS,
  PAGE_HELP,
} from '../lib/helpContent';

interface HelpDrawerProps {
  open: boolean;
  activePage: PageId;
  onClose: () => void;
  onNavigate: (page: PageId) => void;
  onStartTour: (startIndex?: number) => void;
}

export function HelpDrawer({
  open,
  activePage,
  onClose,
  onNavigate,
  onStartTour,
}: HelpDrawerProps) {
  const [tab, setTab] = useState<'current' | 'all' | 'glossary'>('current');
  const [glossaryQuery, setGlossaryQuery] = useState('');
  const [glossaryCategory, setGlossaryCategory] = useState<'All' | 'Indicators' | 'Risk & Sizing' | 'Backtesting' | 'Workflow'>('All');

  const pageGuide = PAGE_HELP[activePage] || PAGE_HELP.dashboard;

  const filteredGlossary = useMemo(() => {
    const q = glossaryQuery.trim().toLowerCase();
    return GLOSSARY_TERMS.filter((item) => {
      if (glossaryCategory !== 'All' && item.category !== glossaryCategory) return false;
      if (!q) return true;
      return (
        item.term.toLowerCase().includes(q) ||
        item.plainEnglish.toLowerCase().includes(q) ||
        item.category.toLowerCase().includes(q)
      );
    });
  }, [glossaryQuery, glossaryCategory]);

  if (!open) return null;

  const matchingTourIndex = GUIDED_TOUR_STEPS.findIndex((s) => s.page === activePage);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div
        className="fixed inset-0 bg-black/60 backdrop-blur-[1px]"
        onClick={onClose}
        aria-hidden="true"
      />
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Help and Guided Walkthrough"
        className="relative w-full max-w-[500px] h-full bg-[#0E1422] border-l border-slate-800 flex flex-col shadow-2xl"
      >
        {/* Drawer Header */}
        <div className="px-5 py-4 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <HelpCircle className="w-4 h-4 text-blue-400 shrink-0" aria-hidden="true" />
            <div className="min-w-0">
              <h2 className="text-sm font-semibold text-slate-100 truncate">
                Workspace Guide & Help
              </h2>
              <p className="text-xs text-slate-400 truncate">
                Viewing: {pageGuide.title} · Press ? anytime
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close help guide"
            className="min-w-[44px] min-h-[44px] sm:min-w-0 sm:min-h-0 sm:w-9 sm:h-9 -mr-1.5 sm:mr-0 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 hover:bg-slate-800/70 cursor-pointer shrink-0"
          >
            <X className="w-5 h-5 sm:w-4 sm:h-4" />
          </button>
        </div>

        {/* Guided Tour Quick Launch Strip */}
        <div className="px-4 sm:px-5 py-3.5 border-b border-slate-800 bg-[#111827] flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-xs font-semibold text-slate-100">Interactive 8-Step Walkthrough</p>
            <p className="text-[11px] text-slate-400">
              Guided step-by-step tour across Market Data, Strategies, Backtest, Portfolio Lab, and Scanner.
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => {
                onClose();
                onStartTour(0);
              }}
              className="min-h-[40px] sm:min-h-0 sm:h-8 px-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
            >
              <Compass className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Start Tour</span>
            </button>
            {matchingTourIndex > 0 && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onStartTour(matchingTourIndex);
                }}
                className="min-h-[40px] sm:min-h-0 sm:h-8 px-2.5 rounded-lg border border-slate-700 hover:bg-slate-800 text-slate-200 text-xs cursor-pointer whitespace-nowrap"
              >
                From Here
              </button>
            )}
          </div>
        </div>

        {/* Segmented Navigation Tabs */}
        <div className="px-4 sm:px-5 pt-3 pb-2 border-b border-slate-800">
          <div className="grid grid-cols-3 gap-1 p-1 rounded-lg bg-[#0B0F17] border border-slate-800 text-xs">
            <button
              type="button"
              onClick={() => setTab('current')}
              className={`min-h-[38px] sm:min-h-0 sm:h-8 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'current' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              This Page
            </button>
            <button
              type="button"
              onClick={() => setTab('all')}
              className={`min-h-[38px] sm:min-h-0 sm:h-8 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'all' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              All Views
            </button>
            <button
              type="button"
              onClick={() => setTab('glossary')}
              className={`min-h-[38px] sm:min-h-0 sm:h-8 rounded-md font-medium transition-colors cursor-pointer whitespace-nowrap ${
                tab === 'glossary' ? 'bg-blue-600 text-white' : 'text-slate-400 hover:text-slate-200'
              }`}
            >
              Glossary ({GLOSSARY_TERMS.length})
            </button>
          </div>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-6">
          {tab === 'current' && (
            <>
              <section className="space-y-2">
                <p className="text-xs font-medium text-blue-400">Current Workspace</p>
                <h3 className="text-lg font-semibold text-slate-50">{pageGuide.title}</h3>
                <p className="text-sm text-slate-300 leading-relaxed">{pageGuide.purpose}</p>
                <p className="text-xs text-slate-400 leading-relaxed">
                  <span className="font-medium text-slate-300">When to use it:</span> {pageGuide.whenToUse}
                </p>
              </section>

              <section className="pt-4 border-t border-slate-800 space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Step-by-Step Guide
                </h4>
                <ol className="space-y-2.5 text-xs text-slate-200 leading-relaxed">
                  {pageGuide.steps.map((step, i) => (
                    <li key={i} className="flex items-start gap-3">
                      <span className="w-5 h-5 rounded-md bg-blue-600/20 text-blue-300 font-mono text-[11px] font-semibold inline-flex items-center justify-center shrink-0 mt-0.5 tabular-nums">
                        {i + 1}
                      </span>
                      <span>{step}</span>
                    </li>
                  ))}
                </ol>
              </section>

              <section className="pt-4 border-t border-slate-800 space-y-3">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-slate-400">
                  Key Functions & Terms on This Screen
                </h4>
                <dl className="divide-y divide-slate-800/80 text-xs">
                  {pageGuide.controls.map((ctrl) => (
                    <div key={ctrl.name} className="py-2.5 first:pt-0 last:pb-0">
                      <dt className="font-semibold text-slate-100">{ctrl.name}</dt>
                      <dd className="mt-1 text-slate-400 leading-relaxed">{ctrl.description}</dd>
                    </div>
                  ))}
                </dl>
              </section>

              {pageGuide.nextPage && (
                <section className="pt-4 border-t border-slate-800">
                  <div className="p-4 rounded-xl bg-[#111827] border border-slate-800 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-[11px] text-slate-400">Recommended Next Step</p>
                      <p className="text-sm font-semibold text-slate-100 mt-0.5">
                        {pageGuide.nextPage.label}
                      </p>
                      <p className="text-xs text-slate-400 mt-0.5">{pageGuide.nextPage.reason}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        onNavigate(pageGuide.nextPage!.id);
                      }}
                      className="h-9 px-3.5 inline-flex items-center gap-1.5 rounded-lg bg-[#0B0F17] hover:bg-blue-600 border border-slate-700 hover:border-blue-500 text-slate-200 hover:text-white text-xs font-medium cursor-pointer whitespace-nowrap shrink-0 transition-colors"
                    >
                      <span>Open</span>
                      <ArrowRight className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </section>
              )}
            </>
          )}

          {tab === 'all' && (
            <div className="space-y-2">
              <p className="text-xs text-slate-400 pb-1">
                Click any workspace below to jump straight to it and view its dedicated guide.
              </p>
              <div className="divide-y divide-slate-800/80">
                {NAV_ITEMS.map((nav, idx) => {
                  const guide = PAGE_HELP[nav.id];
                  const Icon = nav.icon;
                  const isCurrent = nav.id === activePage;
                  return (
                    <button
                      key={nav.id}
                      type="button"
                      onClick={() => {
                        onNavigate(nav.id);
                        setTab('current');
                      }}
                      className={`w-full py-3 px-2.5 text-left flex items-start justify-between gap-3 rounded-lg transition-colors cursor-pointer ${
                        isCurrent ? 'bg-blue-600/15' : 'hover:bg-slate-800/50'
                      }`}
                    >
                      <div className="flex items-start gap-3 min-w-0">
                        <Icon
                          className={`w-4 h-4 shrink-0 mt-0.5 ${
                            isCurrent ? 'text-blue-400' : 'text-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-semibold text-slate-100">
                            <span className="font-mono text-slate-500 mr-1.5 tabular-nums">
                              {String(idx + 1).padStart(2, '0')}.
                            </span>
                            {guide.title}
                            {isCurrent && (
                              <span className="ml-2 text-[11px] font-normal text-blue-400">
                                · Current
                              </span>
                            )}
                          </p>
                          <p className="text-xs text-slate-400 mt-0.5 leading-relaxed">
                            {guide.tagline}
                          </p>
                        </div>
                      </div>
                      <ArrowRight className="w-3.5 h-3.5 text-slate-500 shrink-0 mt-1" aria-hidden="true" />
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {tab === 'glossary' && (
            <div className="space-y-4">
              <div className="space-y-2.5">
                <div className="relative">
                  <Search
                    className="w-3.5 h-3.5 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2"
                    aria-hidden="true"
                  />
                  <input
                    type="text"
                    value={glossaryQuery}
                    onChange={(e) => setGlossaryQuery(e.target.value)}
                    aria-label="Search trading glossary"
                    placeholder="Search terms (RS Rating, VCP, Expectancy, Walk-Forward...)"
                    className="w-full h-9 pl-9 pr-3 rounded-lg bg-[#0B0F17] border border-slate-700 text-xs text-slate-100 placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  {(['All', 'Indicators', 'Risk & Sizing', 'Backtesting', 'Workflow'] as const).map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      onClick={() => setGlossaryCategory(cat)}
                      className={`h-7 px-2.5 rounded-md text-[11px] font-medium cursor-pointer transition-colors whitespace-nowrap ${
                        glossaryCategory === cat
                          ? 'bg-blue-600 text-white'
                          : 'bg-[#0B0F17] border border-slate-800 text-slate-400 hover:text-slate-200'
                      }`}
                    >
                      {cat}
                    </button>
                  ))}
                </div>
              </div>

              {filteredGlossary.length === 0 ? (
                <p className="py-8 text-center text-xs text-slate-400">
                  No terms match "{glossaryQuery}".
                </p>
              ) : (
                <dl className="divide-y divide-slate-800/80 text-xs">
                  {filteredGlossary.map((item) => (
                    <div key={item.term} className="py-3 first:pt-0">
                      <dt className="flex items-baseline justify-between gap-2">
                        <span className="font-semibold text-slate-100">{item.term}</span>
                        <span className="text-[11px] text-slate-500 shrink-0">{item.category}</span>
                      </dt>
                      <dd className="mt-1 text-slate-400 leading-relaxed">{item.plainEnglish}</dd>
                    </div>
                  ))}
                </dl>
              )}
            </div>
          )}
        </div>

        {/* Quiet Keyboard Footer */}
        <div className="px-5 py-3 border-t border-slate-800 bg-[#0B0F17]/90 flex items-center justify-between text-[11px] text-slate-500 font-mono">
          <span>? Help · Ctrl+K Quick Jump</span>
          <span>Live Trading Disabled</span>
        </div>
      </aside>
    </div>
  );
}

interface GuidedTourOverlayProps {
  stepIndex: number | null;
  onChangeStep: (nextIndex: number) => void;
  onExit: () => void;
  onOpenFullGuide: () => void;
}

export function GuidedTourOverlay({
  stepIndex,
  onChangeStep,
  onExit,
  onOpenFullGuide,
}: GuidedTourOverlayProps) {
  if (stepIndex === null) return null;
  const total = GUIDED_TOUR_STEPS.length;
  const safeIdx = Math.max(0, Math.min(total - 1, stepIndex));
  const step = GUIDED_TOUR_STEPS[safeIdx];
  const progressPct = Math.round(((safeIdx + 1) / total) * 100);

  return (
    <div
      role="dialog"
      aria-label={`Guided Walkthrough Step ${safeIdx + 1} of ${total}`}
      className="fixed bottom-[calc(4rem+env(safe-area-inset-bottom))] lg:bottom-5 inset-x-3 sm:inset-x-auto sm:right-5 z-40 sm:w-[400px] max-h-[60vh] overflow-y-auto rounded-xl bg-[#0E1422] border border-blue-500/50 shadow-2xl"
    >
      {/* Thin Progress Line */}
      <div className="h-1 bg-slate-800 w-full">
        <div
          className="h-full bg-blue-500 transition-[width] duration-200"
          style={{ width: `${progressPct}%` }}
        />
      </div>

      <div className="p-3.5 sm:p-4 space-y-2.5 sm:space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[11px] font-mono tabular-nums text-blue-400">
              Guided Walkthrough · Step {safeIdx + 1} of {total}
            </p>
            <h3 className="text-sm font-semibold text-slate-50 mt-0.5">{step.title}</h3>
          </div>
          <button
            type="button"
            onClick={onExit}
            aria-label="Exit guided tour"
            className="min-w-[36px] min-h-[36px] -mr-1.5 -mt-1 inline-flex items-center justify-center rounded-lg text-slate-400 hover:text-slate-100 cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-300 leading-relaxed">{step.whatItDoes}</p>

        <div className="p-2.5 sm:p-3 rounded-lg bg-[#111827] border border-slate-800 space-y-1 text-xs">
          <p className="font-medium text-emerald-400">Try this right now</p>
          <p className="text-slate-300 leading-relaxed">{step.tryNow}</p>
        </div>

        <p className="hidden sm:block text-[11px] text-slate-400 leading-relaxed">
          <span className="text-slate-300 font-medium">Tip:</span> {step.tip}
        </p>

        <div className="pt-2 border-t border-slate-800 flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={onOpenFullGuide}
            className="min-h-[38px] sm:min-h-0 text-xs text-slate-400 hover:text-blue-300 inline-flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
          >
            <BookOpen className="w-3.5 h-3.5" aria-hidden="true" />
            <span>Page Guide</span>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={safeIdx === 0}
              onClick={() => onChangeStep(safeIdx - 1)}
              className="min-h-[38px] sm:min-h-0 sm:h-8 px-3 sm:px-2.5 inline-flex items-center gap-1 rounded-lg border border-slate-700 hover:bg-slate-800 disabled:opacity-40 text-xs text-slate-200 cursor-pointer whitespace-nowrap"
            >
              <ChevronLeft className="w-3.5 h-3.5" aria-hidden="true" />
              <span>Back</span>
            </button>
            {safeIdx < total - 1 ? (
              <button
                type="button"
                onClick={() => onChangeStep(safeIdx + 1)}
                className="min-h-[38px] sm:min-h-0 sm:h-8 px-3.5 sm:px-3 inline-flex items-center gap-1 rounded-lg bg-blue-600 hover:bg-blue-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                <span>Next</span>
                <ChevronRight className="w-3.5 h-3.5" aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                onClick={onExit}
                className="min-h-[38px] sm:min-h-0 sm:h-8 px-3.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-medium cursor-pointer whitespace-nowrap"
              >
                Finish Tour
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
