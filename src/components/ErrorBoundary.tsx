import React, { Component, ReactNode } from 'react';
import { ShieldAlert, RotateCcw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): State {
    return {
      hasError: true,
      errorMessage: error.message || 'An unexpected error occurred.',
    };
  }

  render() {
    if (this.state.hasError) {
      let friendly = this.state.errorMessage;
      try {
        const parsed = JSON.parse(this.state.errorMessage);
        if (parsed && typeof parsed.error === 'string') {
          friendly = `Database access check (${parsed.operationType || 'read'}): ${parsed.error}`;
        }
      } catch {
        // Keep original message
      }

      return (
        <div className="min-h-screen bg-[#0B141A] text-[#E9EDEF] flex items-center justify-center p-6">
          <div className="max-w-md w-full bg-[#111B21] border border-[#2A3942] rounded-xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-[#EA4335]">
              <ShieldAlert className="w-6 h-6 shrink-0" />
              <h1 className="text-lg font-semibold text-[#E9EDEF]">Security Boundary Interrupted</h1>
            </div>
            <p className="text-sm text-[#8696A0] leading-relaxed break-words">{friendly}</p>
            <button
              onClick={() => window.location.reload()}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#00A884] text-[#0B141A] text-sm font-semibold rounded-lg hover:bg-[#06CF9C] transition-colors whitespace-nowrap"
            >
              <RotateCcw className="w-4 h-4" />
              Reload Paksap
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
