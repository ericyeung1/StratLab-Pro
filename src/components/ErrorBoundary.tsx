import React from 'react';
import { AlertTriangle, RotateCcw, Home } from 'lucide-react';

interface ErrorBoundaryProps {
  children: React.ReactNode;
  resetKey?: string | number;
  onReturnDashboard?: () => void;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = { hasError: false, errorMessage: '' };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const message =
      error instanceof Error
        ? error.message
        : 'An unexpected rendering issue interrupted this workspace.';
    return { hasError: true, errorMessage: message };
  }

  componentDidCatch(error: unknown, info: React.ErrorInfo): void {
    console.error('[Workspace ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, errorMessage: '' });
    }
  }

  handleReset = (): void => {
    this.setState({ hasError: false, errorMessage: '' });
  };

  render(): React.ReactNode {
    if (this.state.hasError) {
      return (
        <div
          role="alert"
          className="mx-auto my-10 max-w-lg rounded-lg border border-[#1E2430] bg-[#10141C] p-6"
        >
          <div className="flex items-start gap-3">
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-400" />
            <div className="min-w-0 flex-1">
              <h2 className="text-base font-semibold text-slate-50">
                This workspace ran into an unexpected error
              </h2>
              <p className="mt-1.5 text-sm text-slate-400 leading-relaxed">
                Your saved research data, strategies, and paper orders are safe in the local database.
              </p>
              {this.state.errorMessage && (
                <p className="mt-3 rounded-md border border-[#232B3A] bg-[#0B0E14] px-3 py-2 font-mono text-xs text-slate-300 break-words">
                  {this.state.errorMessage}
                </p>
              )}
              <div className="mt-5 flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  onClick={this.handleReset}
                  className="inline-flex items-center gap-1.5 rounded-md bg-blue-600 hover:bg-blue-500 px-3.5 py-2 text-xs font-medium text-white whitespace-nowrap transition-colors"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Try Again
                </button>
                {this.props.onReturnDashboard && (
                  <button
                    type="button"
                    onClick={() => {
                      this.handleReset();
                      this.props.onReturnDashboard?.();
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#273142] bg-[#161B26] hover:bg-[#1C2332] px-3.5 py-2 text-xs font-medium text-slate-200 whitespace-nowrap transition-colors"
                  >
                    <Home className="h-3.5 w-3.5" />
                    Return to Dashboard
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
